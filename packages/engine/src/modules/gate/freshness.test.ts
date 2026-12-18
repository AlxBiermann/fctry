import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brief, GateRun, GateView, Proof, Task } from "@fctry/core";
import { settled } from "../../engine.ts";
import { tasksModule } from "../tasks/index.ts";
import { fixture, gitIn } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { gateModule } from "./index.ts";

const SPEC = [
  "## Goal",
  "Demo",
  "",
  "## Scope",
  "`src/**`",
  "",
  "## Proof criteria",
  "- **P1** ok file exists: `test -f ok.txt` exits 0",
  "- **P2** (screenshot) the page renders",
  "",
].join("\n");

let f: Fixture;
let id: string;
let png: string;
let worktree: string;

beforeEach(async () => {
  f = await fixture([tasksModule, gateModule]);
  mkdirSync(join(f.repo, ".fctry"), { recursive: true });
  writeFileSync(join(f.repo, ".fctry", "gate.json"), JSON.stringify({ schema: 1, checks: [] }));
  gitIn(f.repo, "add", ".");
  gitIn(f.repo, "commit", "-q", "-m", "gate");
  await f.call("project.add", { path: f.repo });
  ({ id } = await f.call<{ id: string }>("task.create", {
    project: "demo",
    kind: "build",
    title: "Demo",
    spec: SPEC,
  }));
  const brief = await f.call<Brief>("task.start", { id }, "agent");
  if (brief.task.worktree === null) throw new Error("Missing build worktree");
  worktree = brief.task.worktree.path;
  writeFileSync(join(worktree, "ok.txt"), "ok\n");
  gitIn(worktree, "add", ".");
  gitIn(worktree, "commit", "-q", "-m", "ok file");
  png = join(f.root, "shot.png");
  writeFileSync(png, "png bytes");
});

afterEach(async () => {
  await f.cleanup();
});

function task(): Task {
  const row = f.engine.store.tasks.get(id);
  if (row === null) throw new Error(`no task ${id}`);
  return row;
}

function attachShot(): Promise<Proof> {
  return f.call<Proof>("proof.attach", { id, criterion: "P2", kind: "screenshot", path: png });
}

/** Advances as the agent would and waits for the gate and the move it makes. */
async function advanceAndGate(): Promise<GateView> {
  await f.call("task.advance", { id }, "agent");
  return f.call<GateView>("gate.get", { id, wait: true }, "agent");
}

async function humanGate(): Promise<GateRun | null> {
  await f.call("gate.run", { id }, "ui");
  return (await f.call<GateView>("gate.get", { id, wait: true }, "ui")).run;
}

async function approve(): Promise<void> {
  const reviewer = await f.call<Brief>("task.start", { id, role: "reviewer" }, "agent");
  await f.call(
    "review.submit",
    { id, sessionId: reviewer.sessionId, verdict: "approve", findings: [] },
    "agent",
  );
}

/** Hold the next gate open until the reviewer has submitted, without relying on timings. */
async function startRerun() {
  const check = Promise.withResolvers<{ status: "pass" | "fail"; lines: string[] }>();
  f.engine.gateChecks.register({
    id: "demo:check",
    pluginId: "demo",
    projectId: "demo",
    kind: "function",
    run: () => check.promise,
  });
  await f.call("gate.run", { id }, "ui");
  return async (status: "pass" | "fail") => {
    check.resolve({ status, lines: [] });
    return (await f.call<GateView>("gate.get", { id, wait: true }, "ui")).run;
  };
}

/** Stop a review transition inside an actual plugin guard while other commands run. */
function holdReviewGuard(explicitGate = false) {
  const { guards, processes } = f.engine;
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  guards.register(
    "demo:wait",
    async () => {
      entered.resolve(undefined);
      await release.promise;
      return { ok: true };
    },
    "demo",
  );
  const process = processes.effective("demo", "core/build");
  processes.add("core", {
    ...process,
    transitions: process.transitions.map((transition) =>
      transition.guards.includes("review.approved")
        ? {
            ...transition,
            guards: [...transition.guards, ...(explicitGate ? ["gate.green"] : []), "demo:wait"],
          }
        : transition,
    ),
  });
  return {
    entered: entered.promise,
    release: () => {
      release.resolve(undefined);
    },
  };
}

async function fixRound() {
  await attachShot();
  await advanceAndGate();
  const reviewer = await f.call<Brief>("task.start", { id, role: "reviewer" }, "agent");
  await f.call(
    "review.submit",
    {
      id,
      sessionId: reviewer.sessionId,
      verdict: "changes-requested",
      findings: [{ severity: "major", file: "ok.txt", line: 1, summary: "Explain the result." }],
    },
    "agent",
  );
  writeFileSync(join(worktree, "ok.txt"), "ok: all checks passed\n");
  await attachShot();
  await advanceAndGate();
}

describe("approval while the gate is running", () => {
  it.each(["fixed first", "approved first"])("moves to PR on green: %s", async (order) => {
    await fixRound();
    const finish = await startRerun();
    if (order === "approved first") await approve();
    await f.call("review.resolve", { id, finding: "R1-F1", resolution: "fixed" }, "agent");
    if (order === "fixed first") await approve();
    expect(task()).toMatchObject({ stage: "reviewing", status: "active" });
    await expect(f.call("task.advance", { id, to: "pr" }, "agent")).rejects.toMatchObject({
      code: "guard_failed",
      reasons: [expect.stringContaining("still going")],
    });
    expect((await finish("pass"))?.green).toBe(true);
    expect(task()).toMatchObject({ stage: "pr", status: "active" });
  });

  it("waits for the final required answer even after the gate turns green", async () => {
    await fixRound();
    const finish = await startRerun();
    await approve();
    await finish("pass");
    expect(task()).toMatchObject({ stage: "reviewing", status: "active" });
    await f.call("review.resolve", { id, finding: "R1-F1", resolution: "fixed" }, "agent");
    expect(task().stage).toBe("pr");
  });

  it("does not turn a fixed finding into an approval", async () => {
    await fixRound();
    await f.call("review.resolve", { id, finding: "R1-F1", resolution: "fixed" }, "agent");
    await humanGate();
    await expect(f.call("task.advance", { id, to: "pr" }, "agent")).rejects.toMatchObject({
      code: "guard_failed",
      reasons: [expect.stringContaining("reviewer must still approve")],
    });
    expect(task()).toMatchObject({ stage: "reviewing", status: "active" });
  });

  it("reports the failed check rather than escalating a running gate", async () => {
    await attachShot();
    await advanceAndGate();
    const finish = await startRerun();
    await approve();
    await finish("fail");
    expect(task()).toMatchObject({ stage: "reviewing", status: "needs_human" });
    expect(task().needs_human_reason).toContain("is red: demo:check");
  });

  it("does not reuse an approval from an earlier visit on the same diff", async () => {
    await attachShot();
    await advanceAndGate();
    await approve();
    await f.call("feedback.add", { id, items: [{ source: "github", body: "Check again" }] });
    await advanceAndGate();
    await humanGate();
    expect(task()).toMatchObject({ stage: "reviewing", status: "active" });
    await expect(f.call("task.advance", { id, to: "pr" }, "agent")).rejects.toMatchObject({
      code: "guard_failed",
      reasons: [expect.stringContaining("current review round")],
    });
    await approve();
    expect(task().stage).toBe("pr");
  });

  it("drops the old approval when the task leaves and reenters review during a guard", async () => {
    await attachShot();
    await advanceAndGate();
    const finish = await startRerun();
    await approve();
    const hold = holdReviewGuard();
    const completing = finish("pass");
    await hold.entered;
    try {
      for (const stage of ["building", "reviewing"]) {
        await f.engine.invoke("task.override", { id, stage, mode: "continue" }, "ui");
      }
    } finally {
      hold.release();
    }
    await completing;
    expect(task()).toMatchObject({ stage: "reviewing", status: "active" });
  });

  it("does not reuse an explicit gate.green result after a newer run fails", async () => {
    await attachShot();
    await advanceAndGate();
    const finish = await startRerun();
    await approve();
    const hold = holdReviewGuard(true);
    const completing = finish("pass");
    await hold.entered;
    try {
      f.engine.gateChecks.register({
        id: "demo:check",
        pluginId: "demo",
        projectId: "demo",
        kind: "function",
        run: () => Promise.resolve({ status: "fail", lines: [] }),
      });
      await f.engine.invoke("gate.run", { id }, "ui");
      await f.engine.invoke("gate.get", { id, wait: true }, "ui");
    } finally {
      hold.release();
    }
    await completing;
    expect(task()).toMatchObject({ stage: "reviewing", status: "needs_human" });
    expect(task().needs_human_reason).toContain("is red: demo:check");
  });

  it.each(["before", "after"])("rejects a stale gate when edited %s approval", async (when) => {
    await attachShot();
    await advanceAndGate();
    const finish = await startRerun();
    if (when === "after") await approve();
    writeFileSync(join(worktree, "ok.txt"), "not checked\n");
    if (when === "before") await approve();
    await finish("pass");
    expect(task()).toMatchObject({ stage: "reviewing", status: "needs_human" });
    expect(task().needs_human_reason).toContain("green gate ran on an earlier change");
  });

  it("allows a new approval when the gate is current but the old approval is stale", async () => {
    await fixRound();
    await approve();
    writeFileSync(join(worktree, "ok.txt"), "new fix\n");
    await attachShot();
    expect((await humanGate())?.green).toBe(true);
    await f.call("review.resolve", { id, finding: "R1-F1", resolution: "fixed" }, "agent");
    expect(task()).toMatchObject({ stage: "reviewing", status: "active" });
    await expect(f.call("task.advance", { id, to: "pr" })).rejects.toMatchObject({
      code: "guard_failed",
      reasons: ["The approval is for an earlier change."],
    });
    await approve();
    expect(task().stage).toBe("pr");
  });

  it.each(["pass", "fail"] as const)(
    "settles a %s during pause on continuation",
    async (status) => {
      await attachShot();
      await advanceAndGate();
      const finish = await startRerun();
      await approve();
      const handover = { summary: "Wait for QA", done: [], next: [], openQuestions: [], files: [] };
      await f.call("task.pause", { id, handover }, "ui");
      await finish(status);
      expect(task()).toMatchObject({ stage: "reviewing", status: "paused" });
      await f.call("task.continue", { id }, "agent");
      expect(task()).toMatchObject(
        status === "pass"
          ? { stage: "pr", status: "active" }
          : { stage: "reviewing", status: "needs_human" },
      );
    },
  );

  it("escalates an approved rerun interrupted by daemon shutdown on recovery", async () => {
    await attachShot();
    await advanceAndGate();
    const finish = await startRerun();
    await approve();
    await gateModule.stop?.(f.engine);
    expect((await finish("pass"))?.green).toBeNull();
    await gateModule.start?.(f.engine);
    expect(task()).toMatchObject({ stage: "reviewing", status: "needs_human" });
    expect(task().needs_human_reason).toContain("is red: demo:check");
  });
});

describe("gate freshness", () => {
  it("does not invalidate a gate for a general attachment that proved no criterion", async () => {
    await attachShot();
    const extra = await f.call<Proof>("proof.attach", { id, kind: "screenshot", path: png });
    expect((await advanceAndGate()).run?.green).toBe(true);
    await f.call("proof.remove", { id, proof: extra.id }, "ui");
    await approve();
    expect(task()).toMatchObject({ stage: "pr", status: "active" });
  });

  it("lets no approval move a change to PR on a green gate whose proof was removed", async () => {
    const shot = await attachShot();
    const green = (await advanceAndGate()).run;
    expect(green?.green).toBe(true);
    expect(task().stage).toBe("reviewing");

    await f.call("proof.remove", { id, proof: shot.id, reason: "wrong page" }, "ui");
    const stale = `A passing proof was removed after the green gate run ${green?.id ?? ""}. Run the gate again: fctry gate run ${id}.`;
    await expect(f.call("task.advance", { id, to: "pr" }, "ui")).rejects.toMatchObject({
      code: "guard_failed",
      reasons: expect.arrayContaining([stale]) as unknown,
    });

    await approve();
    expect(task()).toMatchObject({
      stage: "reviewing",
      status: "needs_human",
      needs_human_reason: stale,
    });
    // The green run stays in the history as it was recorded.
    expect(f.engine.store.gateRuns.get(green?.id ?? "")?.green).toBe(true);

    // A human can still override on purpose.
    await f.call("task.resolve", { id, action: "override" }, "ui");
    expect(task()).toMatchObject({ stage: "pr", status: "active" });
  });

  it("moves an approved change on after a fresh green gate, never on a red one", async () => {
    const shot = await attachShot();
    await advanceAndGate();
    await f.call("proof.remove", { id, proof: shot.id }, "ui");

    // A fresh run without the evidence is red: the approval cannot move on.
    const red = await humanGate();
    expect(red?.green).toBe(false);
    await approve();
    expect(task()).toMatchObject({ stage: "reviewing", status: "needs_human" });
    expect(task().needs_human_reason).toContain(`The gate run ${red?.id ?? ""} is red: proofs.`);

    // New evidence and a fresh green run; a retry goes back through validation and moves on.
    await attachShot();
    expect((await humanGate())?.green).toBe(true);
    await f.call("task.resolve", { id, action: "retry" }, "ui");
    expect(task().stage).toBe("building");
    expect((await advanceAndGate()).run?.green).toBe(true);
    expect(task().stage).toBe("reviewing");
    await approve();
    expect(task()).toMatchObject({ stage: "pr", status: "active" });
  });

  it("runs the gate again for a paused validation whose green run went stale", async () => {
    const shot = await attachShot();
    f.engine.store.tasks.update(id, { status: "paused" });
    f.moveTo(id, "validating");
    const first = await humanGate();
    expect(first?.green).toBe(true);
    expect(task()).toMatchObject({ stage: "validating", status: "paused" });

    // Replacement evidence after the removal is not what the green run judged.
    await f.call("proof.remove", { id, proof: shot.id }, "ui");
    await attachShot();
    f.engine.store.transaction(() => {
      f.engine.store.tasks.update(id, { status: "active" });
      f.engine.emit({
        projectId: "demo",
        taskId: id,
        type: "task.continued",
        actor: "ui",
        data: { sessionId: "s", handoverId: null },
      });
    });
    await settled(f.engine);
    const fresh = await f.call<GateView>("gate.get", { id, wait: true }, "ui");
    expect(fresh.run?.id).not.toBe(first?.id);
    expect(fresh.run?.green).toBe(true);
    expect(task()).toMatchObject({ stage: "reviewing", status: "active" });
  });

  it("judges the criteria as they are when a run starts, not when it was requested", async () => {
    await f.call(
      "spec.set",
      {
        id,
        markdown: `${SPEC}- **P3** never passes: \`false\` exits 0\n`,
        criteriaChanged: "add P3",
      },
      "ui",
    );
    await attachShot();
    const running = f.engine.invoke("gate.run", { id }, "ui");
    // The run has no row yet: the removal is allowed and the run must not judge P3.
    await f.call("spec.remove-criterion", { id, criterion: "P3", reason: "cannot fail" }, "ui");
    await running;
    const run = (await f.call<GateView>("gate.get", { id, wait: true }, "ui")).run;
    expect(run?.green).toBe(true);
    expect(f.engine.store.proofs.listByTask(id).some((p) => p.criterionId === "P3")).toBe(false);
  });

  it("allows a retry once the only failing criterion was removed", async () => {
    const red = await advanceAndGate();
    expect(red.history[0]?.failed).toEqual(["proofs"]);
    expect(task().stage).toBe("building");
    await expect(f.call("task.advance", { id }, "agent")).rejects.toMatchObject({
      code: "guard_failed",
    });

    await f.call("spec.remove-criterion", { id, criterion: "P2", reason: "no page" }, "ui");
    const green = await advanceAndGate();
    expect(green.run?.green).toBe(true);
    expect(task().stage).toBe("reviewing");
  });

  it("keeps refusing an unchanged red run whose failures are not only proofs", async () => {
    writeFileSync(
      join(f.repo, ".fctry", "gate.json"),
      JSON.stringify({ schema: 1, checks: [{ id: "lint", run: "exit 1" }] }),
    );
    await attachShot();
    const red = await advanceAndGate();
    expect(red.history[0]?.failed).toEqual(["lint"]);
    await f.call("spec.remove-criterion", { id, criterion: "P2", reason: "no page" }, "ui");
    await expect(f.call("task.advance", { id }, "agent")).rejects.toMatchObject({
      code: "guard_failed",
      message: "Nothing changed since the red gate run; fix the failed checks first",
    });
  });
});
