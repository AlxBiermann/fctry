import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { boardSchema } from "@fctry/core";
import type { Brief, GateView, Task } from "@fctry/core";
import { gateModule } from "./modules/gate/index.ts";
import { tasksModule } from "./modules/tasks/index.ts";
import { SPEC, fixture, gitIn } from "./modules/tasks/test-helpers.ts";
import type { Fixture } from "./modules/tasks/test-helpers.ts";

let f: Fixture;

beforeEach(async () => {
  f = await fixture([tasksModule, gateModule]);
  mkdirSync(join(f.repo, ".fctry"), { recursive: true });
  writeFileSync(
    join(f.repo, ".fctry", "gate.json"),
    JSON.stringify({
      schema: 1,
      checks: [{ id: "ok-file", run: "test -f ok.txt", fix: "Create ok.txt" }],
    }),
  );
  gitIn(f.repo, "add", ".");
  gitIn(f.repo, "commit", "-q", "-m", "gate");
  await f.call("project.add", { path: f.repo });
});

afterEach(async () => {
  await f.cleanup();
});

function task(id: string): Task {
  const row = f.engine.store.tasks.get(id);
  if (row === null) throw new Error(`no task ${id}`);
  return row;
}

/** Advances the task as its agent would and waits for the gate the move starts to finish. */
async function advanceAndGate(id: string): Promise<GateView> {
  await f.call("task.advance", { id }, "agent");
  return f.call<GateView>("gate.get", { id, wait: true }, "agent");
}

const ticket = {
  source: "github:owner/demo#7",
  externalId: "7",
  title: "ok.txt is missing",
  body: "Error: ENOENT: no such file or directory, open 'ok.txt'",
};

describe("the fix loop", () => {
  it("runs a fix task from inbox through a spec the agent writes, red and green gates, review and merge", async () => {
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      process: "core/fix",
      title: "ok.txt is missing",
      ticket,
    });
    expect(id).toBe("X-1");
    expect(task(id)).toMatchObject({ kind: "build", process_id: "core/fix", stage: "inbox" });

    const brief = await f.call<Brief>("task.start", { id }, "agent");
    expect(brief.task.stage).toBe("fixing");
    expect(brief.skill?.uri).toBe("skill://core/fix/SKILL.md");
    const worktree = brief.task.worktree?.path ?? "";
    expect(existsSync(worktree)).toBe(true);
    expect(task(id).spec_frozen_hash).toBeNull();

    // Without a spec there is nothing to freeze, so the task cannot leave fixing.
    await expect(f.call("task.advance", { id }, "agent")).rejects.toMatchObject({
      code: "guard_failed",
    });

    // The agent writes the spec; P1 is the reproduction. Advancing freezes it and runs the gate.
    await f.call("spec.set", { id, markdown: SPEC }, "agent");
    const red = await advanceAndGate(id);
    expect(red.run?.green).toBe(false);
    expect(task(id)).toMatchObject({ stage: "fixing", status: "active", red_rounds: 1 });
    expect(task(id).spec_frozen_hash).not.toBeNull();

    // The frozen reproduction cannot be loosened by the agent.
    const loosened = SPEC.replace("`test -f ok.txt` exits 0", "`true` exits 0");
    await expect(
      f.call("spec.set", { id, markdown: loosened, criteriaChanged: "easier" }, "agent"),
    ).rejects.toMatchObject({ code: "forbidden_actor" });

    writeFileSync(join(worktree, "ok.txt"), "ok\n");
    gitIn(worktree, "add", ".");
    gitIn(worktree, "commit", "-q", "-m", "ok file");
    const green = await advanceAndGate(id);
    expect(green.run?.green).toBe(true);
    expect(task(id)).toMatchObject({ stage: "reviewing", status: "active" });

    const reviewer = await f.call<Brief>("task.start", { id, role: "reviewer" }, "agent");
    await f.call(
      "review.submit",
      {
        id,
        sessionId: reviewer.sessionId,
        verdict: "changes-requested",
        findings: [{ severity: "major", file: "ok.txt", line: 1, summary: "Say why" }],
      },
      "agent",
    );
    // Requested changes go back to fixing, like a red gate.
    expect(task(id)).toMatchObject({ stage: "fixing", status: "active", fix_rounds: 1 });
    await f.call("review.resolve", { id, finding: "R1-F1", resolution: "fixed" }, "agent");
    await advanceAndGate(id);
    expect(task(id).stage).toBe("reviewing");
    const second = await f.call<Brief>("task.start", { id, role: "reviewer" }, "agent");
    await f.call(
      "review.submit",
      { id, sessionId: second.sessionId, verdict: "approve", findings: [] },
      "agent",
    );
    expect(task(id)).toMatchObject({ stage: "pr", status: "active" });

    await f.call(
      "pr.set",
      { id, number: 8, url: "https://example.com/pr/8", state: "merged" },
      "agent",
    );
    expect(task(id)).toMatchObject({ stage: "merged", status: "done" });
  });

  it("keeps core/build the process of a build task without one, next to core/fix on the board", async () => {
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "build",
      title: "Write ok file",
      spec: SPEC,
    });
    expect(id).toBe("B-1");
    expect(task(id)).toMatchObject({ process_id: "core/build", stage: "ready" });

    const build = boardSchema.parse(await f.call("board.get", { area: "build" }));
    expect(build.processes.map((process) => process.ref)).toEqual(["core/build", "core/fix"]);
    expect(build.columns.flatMap((column) => column.cards.map((card) => card.id))).toEqual([id]);
    const fix = boardSchema.parse(
      await f.call("board.get", { area: "build", process: "core/fix" }),
    );
    expect(fix.columns.map((column) => column.stage.id)).toEqual([
      "inbox",
      "fixing",
      "validating",
      "reviewing",
      "pr",
      "merged",
    ]);
  });
});
