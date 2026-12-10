import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brief, GateView, Task } from "@fctry/core";
import { gateModule } from "./modules/gate/index.ts";
import { tasksModule } from "./modules/tasks/index.ts";
import { SPEC, fixture, gitIn } from "./modules/tasks/test-helpers.ts";
import type { Fixture } from "./modules/tasks/test-helpers.ts";

let f: Fixture;

function writeGate(root: string, checks: unknown[]): void {
  mkdirSync(join(root, ".fctry"), { recursive: true });
  writeFileSync(join(root, ".fctry", "gate.json"), JSON.stringify({ schema: 1, checks }));
}

beforeEach(async () => {
  f = await fixture([tasksModule, gateModule]);
  writeGate(f.repo, [{ id: "ok-file", run: "test -f ok.txt", fix: "Create ok.txt" }]);
  gitIn(f.repo, "add", ".");
  gitIn(f.repo, "commit", "-q", "-m", "gate");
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
  // `call` also waits for the move the finished gate makes through `onEvent`.
  return f.call<GateView>("gate.get", { id, wait: true }, "agent");
}

function checkIds(view: GateView): string[] {
  return view.run?.checks.map((check) => check.id) ?? [];
}

describe("the build loop", () => {
  it("runs a build task from ready through red and green gates, review and merge", async () => {
    await f.call("project.add", { path: f.repo });
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "build",
      title: "Write ok file",
      spec: SPEC,
    });
    expect(id).toBe("B-1");

    const brief = await f.call<Brief>("task.start", { id }, "agent");
    expect(brief.task.stage).toBe("building");
    expect(brief.skill?.uri).toBe("skill://core/build/SKILL.md");
    const worktree = brief.task.worktree?.path ?? "";
    expect(worktree.endsWith("-worktrees/B-1")).toBe(true);
    expect(existsSync(worktree)).toBe(true);
    expect(task(id).spec_frozen_hash).not.toBeNull();

    // Red: the file is missing, so the check and the proof fail and the task goes back.
    const red = await advanceAndGate(id);
    expect(red.run?.green).toBe(false);
    expect(checkIds(red)).toEqual(["ok-file", "proofs"]);
    expect(red.run?.report?.split("\n").at(-1)).toBe("gate: RED (ok-file, proofs)");
    expect(red.run?.report).toContain("fix: Create ok.txt");
    expect(task(id)).toMatchObject({ stage: "building", status: "active", red_rounds: 1 });

    // Advancing again without any change is refused before a gate runs: no round is burned.
    await expect(f.call("task.advance", { id }, "agent")).rejects.toMatchObject({
      code: "guard_failed",
      message: "Nothing changed since the red gate run; fix the failed checks first",
    });
    expect(task(id)).toMatchObject({ stage: "building", status: "active", red_rounds: 1 });
    expect(f.engine.store.gateRuns.listByTask(id)).toHaveLength(1);

    // A change that leaves the same red report means no progress: a human is asked.
    writeFileSync(join(worktree, "notes.txt"), "unrelated\n");
    gitIn(worktree, "add", ".");
    gitIn(worktree, "commit", "-q", "-m", "notes");
    const again = await advanceAndGate(id);
    expect(again.run?.id).not.toBe(red.run?.id);
    expect(again.run?.green).toBe(false);
    expect(task(id)).toMatchObject({
      stage: "building",
      status: "needs_human",
      needs_human_reason: "Gate report did not change between rounds: ok-file, proofs",
    });
    await expect(f.call("task.advance", { id }, "agent")).rejects.toMatchObject({
      code: "conflict",
    });

    await f.call("task.resolve", { id, action: "retry" }, "ui");
    expect(task(id)).toMatchObject({ stage: "building", status: "active", red_rounds: 0 });

    // The fix, plus a branch-side gate file that would loosen the gate if it were read.
    writeFileSync(join(worktree, "ok.txt"), "ok\n");
    writeGate(worktree, [{ id: "branch-only", run: "exit 1" }]);
    gitIn(worktree, "add", ".");
    gitIn(worktree, "commit", "-q", "-m", "ok file");

    const green = await advanceAndGate(id);
    expect(checkIds(green)).toEqual(["ok-file", "proofs"]);
    expect(green.run?.green).toBe(true);
    expect(green.run?.report?.split("\n").at(-1)).toBe("gate: GREEN");
    expect(green.history.map((run) => run.green)).toEqual([true, false, false]);
    expect(task(id)).toMatchObject({ stage: "reviewing", status: "active" });
    const proofs = f.engine.store.proofs.listByTask(id);
    expect(proofs.some((p) => p.criterionId === "P1" && p.passed)).toBe(true);

    const reviewer = await f.call<Brief>("task.start", { id, role: "reviewer" }, "agent");
    expect(reviewer.role).toBe("reviewer");
    expect(reviewer.sessionId).not.toBe(brief.sessionId);
    await f.call(
      "review.submit",
      { id, sessionId: reviewer.sessionId, verdict: "approve", findings: [] },
      "agent",
    );
    expect(task(id)).toMatchObject({ stage: "pr", status: "active" });

    await f.call(
      "pr.set",
      { id, number: 7, url: "https://example.com/pr/7", state: "merged" },
      "agent",
    );
    const done = task(id);
    expect(done).toMatchObject({ stage: "merged", status: "done" });
    expect(done.finished_at).not.toBeNull();
    expect(existsSync(worktree)).toBe(false);
    // The branch stays.
    expect(gitIn(f.repo, "branch", "--list", done.branch ?? "")).not.toBe("");
  });
});
