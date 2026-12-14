import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FctryError } from "@fctry/core";
import type { Brief, Task } from "@fctry/core";
import { settled } from "../../engine.ts";
import type * as Git from "../../git.ts";
import { SPEC, fixture, gitIn } from "./test-helpers.ts";
import type { Fixture } from "./test-helpers.ts";

/** The next `git worktree add` waits for `released`, before or after git ran. */
const worktreeAdd = vi.hoisted(() => ({
  hold: null as null | {
    when: "before" | "after";
    entered: () => void;
    released: Promise<undefined>;
  },
}));

vi.mock("../../git.ts", async (importOriginal) => {
  const real = await importOriginal<typeof Git>();
  return {
    ...real,
    gitOk: async (cwd: string, args: string[]) => {
      const hold = args[0] === "worktree" && args[1] === "add" ? worktreeAdd.hold : null;
      if (hold === null) return real.gitOk(cwd, args);
      worktreeAdd.hold = null;
      if (hold.when === "before") {
        hold.entered();
        await hold.released;
        return real.gitOk(cwd, args);
      }
      const result = await real.gitOk(cwd, args);
      hold.entered();
      await hold.released;
      return result;
    },
  };
});

let f: Fixture;

beforeEach(async () => {
  f = await fixture();
});

afterEach(async () => {
  worktreeAdd.hold = null;
  await f.cleanup();
});

function holdWorktreeAdd(when: "before" | "after") {
  const entered = Promise.withResolvers<undefined>();
  const released = Promise.withResolvers<undefined>();
  worktreeAdd.hold = {
    when,
    entered: () => {
      entered.resolve(undefined);
    },
    released: released.promise,
  };
  return {
    entered: entered.promise,
    release: () => {
      released.resolve(undefined);
    },
  };
}

function task(id: string): Task {
  const row = f.engine.store.tasks.get(id);
  if (row === null) throw new Error(`no task ${id}`);
  return row;
}

async function refusal(promise: Promise<unknown>): Promise<FctryError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  await settled(f.engine);
  expect(error).toBeInstanceOf(FctryError);
  return error as FctryError;
}

async function buildTask(): Promise<string> {
  await f.call("project.add", { path: f.repo });
  const { id } = await f.call<{ id: string }>("task.create", {
    project: "demo",
    kind: "build",
    title: "Race",
    spec: SPEC,
  });
  return id;
}

const BRANCH = "fctry/b-1-race";

function worktreePath(): string {
  return join(f.root, "demo-worktrees", "B-1");
}

function notes(id: string): string[] {
  return f.engine.store.events
    .listByTask(id)
    .flatMap((event) => (event.type === "task.note" ? [event.data.text] : []));
}

describe("a start whose task a human changes while git prepares its worktree", () => {
  it("opens no session and drops its new worktree and branch when the task was finished", async () => {
    const id = await buildTask();
    const hold = holdWorktreeAdd("before");
    const starting = f.engine.invoke("task.start", { id }, "agent");
    await hold.entered;
    await f.call("task.override", { id, status: "done" }, "ui");
    hold.release();
    expect((await refusal(starting)).code).toBe("conflict");
    expect(task(id)).toMatchObject({ stage: "merged", status: "done", worktree_path: null });
    expect(f.engine.store.sessions.listOpen(id)).toEqual([]);
    expect(existsSync(worktreePath())).toBe(false);
    expect(gitIn(f.repo, "branch", "--list", BRANCH)).toBe("");

    await f.call("task.override", { id, stage: "ready" }, "ui");
    const brief = await f.call<Brief>("task.start", { id }, "agent");
    expect(brief.task.worktree).toEqual({ path: worktreePath(), branch: BRANCH, baseRef: "main" });
    expect(task(id)).toMatchObject({ stage: "building", status: "active" });
    expect(task(id).automation_held).not.toBe(true);
  });

  it("keeps and records a new worktree that already holds work when the task was cancelled", async () => {
    const id = await buildTask();
    const hold = holdWorktreeAdd("after");
    const starting = f.engine.invoke("task.start", { id }, "agent");
    await hold.entered;
    writeFileSync(join(worktreePath(), "notes.txt"), "draft\n");
    await f.call("task.override", { id, status: "cancelled" }, "ui");
    hold.release();
    expect((await refusal(starting)).code).toBe("conflict");
    expect(task(id)).toMatchObject({
      stage: "ready",
      status: "cancelled",
      worktree_path: worktreePath(),
      branch: BRANCH,
    });
    expect(f.engine.store.sessions.listOpen(id)).toEqual([]);
    expect(existsSync(join(worktreePath(), "notes.txt"))).toBe(true);
    expect(
      notes(id).some((text) => text.startsWith(`The worktree ${worktreePath()} was kept`)),
    ).toBe(true);
  });

  it("removes the worktree it added again for a task cancelled meanwhile and keeps its branch", async () => {
    const id = await buildTask();
    await f.call("task.start", { id }, "agent");
    gitIn(f.repo, "worktree", "remove", worktreePath());
    const hold = holdWorktreeAdd("before");
    const starting = f.engine.invoke("task.start", { id }, "agent");
    await hold.entered;
    await f.call("task.override", { id, status: "cancelled" }, "ui");
    hold.release();
    expect((await refusal(starting)).code).toBe("conflict");
    expect(task(id)).toMatchObject({ status: "cancelled", worktree_path: worktreePath() });
    expect(f.engine.store.sessions.listOpen(id)).toEqual([]);
    expect(existsSync(worktreePath())).toBe(false);
    expect(gitIn(f.repo, "branch", "--list", BRANCH)).toContain(BRANCH);
  });

  it("opens no session when the task left its stage and came back meanwhile", async () => {
    const id = await buildTask();
    await f.call("task.start", { id }, "agent");
    gitIn(f.repo, "worktree", "remove", worktreePath());
    const hold = holdWorktreeAdd("before");
    const starting = f.engine.invoke("task.start", { id }, "agent");
    await hold.entered;
    await f.call("task.override", { id, stage: "pr", mode: "continue" }, "ui");
    await f.call("task.override", { id, stage: "building", mode: "continue" }, "ui");
    hold.release();
    expect((await refusal(starting)).code).toBe("conflict");
    expect(task(id)).toMatchObject({ stage: "building", status: "active" });
    expect(f.engine.store.sessions.listOpen(id)).toEqual([]);
    // The open task keeps its recorded worktree for the next start.
    expect(existsSync(worktreePath())).toBe(true);
    expect((await f.call<Brief>("task.start", { id }, "agent")).task.worktree?.path).toBe(
      worktreePath(),
    );
  });
});

describe("starting a held stage by hand", () => {
  it.each(["task.start", "task.continue"])("lifts the hold on %s", async (command) => {
    const id = await buildTask();
    await f.call("task.start", { id }, "agent");
    await f.call("task.override", { id, stage: "pr" }, "ui");
    expect(task(id).automation_held).toBe(true);
    const brief = await f.call<Brief>(command, { id }, "agent");
    expect(task(id)).toMatchObject({ stage: "pr", status: "active", automation_held: false });
    expect(f.engine.store.sessions.get(brief.sessionId)?.endedAt).toBeNull();
  });
});
