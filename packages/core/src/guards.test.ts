import { describe, expect, it } from "vitest";
import { BUILTIN_GUARD_FNS, NO_WORKTREE_REASON, passingProof } from "./guards.ts";
import type { GuardContext } from "./plugin-api.ts";
import type { GateRun } from "./schemas/gate.ts";
import { BUILTIN_GUARDS, processSchema } from "./schemas/process.ts";
import type { Proof } from "./schemas/proof.ts";
import type { Feedback } from "./schemas/records.ts";
import type { Finding, Review } from "./schemas/review.ts";
import { parseSpec } from "./spec.ts";

const TS = "2026-01-01T10:00:00.000Z";
const KEY = "key-now";

const PROCESS = processSchema.parse({
  schema: 1,
  id: "build",
  kind: "build",
  title: "Build",
  idPrefix: "B",
  worktree: "branch",
  limits: { maxFixRounds: 2, maxRedRounds: 3 },
  detailTabs: ["ticket"],
  stages: [
    { id: "a", title: "A", card: "ready", skill: null, driver: "human" },
    { id: "b", title: "B", card: "done", skill: null, terminal: true },
  ],
  transitions: [{ from: "a", to: "b", guards: [] }],
});

const SPEC =
  "## Goal\n\ng\n\n## Scope\n\ns\n\n## Proof criteria\n\n- **P1** a: `true` exits 0\n- **P2** (screenshot) b";

function context(overrides: Partial<GuardContext> = {}): GuardContext {
  const spec = parseSpec(SPEC);
  return {
    task: {
      id: "B-1",
      project_id: "demo",
      kind: "build",
      process_id: "core/build",
      stage: "a",
      status: "active",
      title: "Demo",
      priority: 2,
      ticket: null,
      input: null,
      spec_md: SPEC,
      spec_frozen_hash: "hash",
      spec_frozen_at: TS,
      worktree_path: "/tmp/demo-worktrees/B-1",
      branch: "fctry/b-1-demo",
      base_ref: "main",
      pr: null,
      agent: null,
      fix_rounds: 0,
      red_rounds: 0,
      last_red_hash: null,
      needs_human_reason: null,
      parent_task_id: null,
      created_at: TS,
      updated_at: TS,
      started_at: TS,
      finished_at: null,
    },
    project: {
      id: "demo",
      name: "Demo",
      repoPath: "/tmp/demo",
      defaultBranch: "main",
      harness: "claude",
      settings: { worktrees: true, autoLaunch: { reviewer: true, worker: false }, agents: {} },
      createdAt: TS,
    },
    process: PROCESS,
    transition: { from: "a", to: "b", guards: [] },
    actor: "agent",
    spec,
    criteria: spec.ok ? spec.spec.criteria : [],
    changeKey: KEY,
    gate: null,
    proofs: [],
    reviews: [],
    feedback: [],
    correctionRule: null,
    ...overrides,
  };
}

function withTask(task: Partial<GuardContext["task"]>, rest: Partial<GuardContext> = {}) {
  const base = context(rest);
  return { ...base, task: { ...base.task, ...task } };
}

function gate(green: boolean | null, changeKey = KEY): GateRun {
  return {
    id: "g1",
    taskId: "B-1",
    trigger: "stage",
    startedAt: TS,
    finishedAt: green === null ? null : TS,
    changeKey,
    head: null,
    configSha: null,
    green,
    checks: [
      {
        id: "lint",
        status: green === false ? "fail" : "pass",
        lines: [],
        fix: null,
        reason: null,
        durationMs: 1,
      },
      {
        id: "proofs",
        status: green === false ? "fail" : "pass",
        lines: [],
        fix: null,
        reason: null,
        durationMs: 1,
      },
    ],
    report: null,
  };
}

function proof(criterionId: string, passed: boolean, changeKey = KEY): Proof {
  return {
    id: `p-${criterionId}`,
    taskId: "B-1",
    criterionId,
    kind: criterionId === "P2" ? "screenshot" : "command",
    claim: null,
    command: null,
    expectExit: null,
    expectOutput: null,
    exitCode: null,
    passed,
    transcriptPath: null,
    artifactPath: null,
    mime: null,
    caption: null,
    changeKey,
    createdAt: TS,
  };
}

function finding(id: string, severity: Finding["severity"], resolution: string | null): Finding {
  return { id, severity, file: "a.ts", line: 1, summary: "s", resolution, post: null };
}

function review(
  round: number,
  verdict: Review["verdict"],
  findings: Finding[],
  changeKey = KEY,
): Review {
  return {
    id: `r${String(round)}`,
    taskId: "B-1",
    round,
    sessionId: "s",
    reviewer: "claude",
    verdict,
    changeKey,
    findings,
    createdAt: TS,
  };
}

function feedback(resolved: boolean): Feedback {
  return {
    id: "f1",
    taskId: "B-1",
    source: "github",
    body: "fix",
    file: null,
    line: null,
    createdAt: TS,
    resolvedAt: resolved ? TS : null,
  };
}

const run = (id: keyof typeof BUILTIN_GUARD_FNS, ctx: GuardContext) => BUILTIN_GUARD_FNS[id](ctx);
const reason = (id: keyof typeof BUILTIN_GUARD_FNS, ctx: GuardContext) => {
  const result = run(id, ctx);
  return result.ok ? null : result.reason;
};

describe("built-in guards", () => {
  it("implements every built-in guard id", () => {
    expect(Object.keys(BUILTIN_GUARD_FNS).sort()).toEqual([...BUILTIN_GUARDS].sort());
  });

  it("spec.valid", () => {
    expect(run("spec.valid", context()).ok).toBe(true);
    expect(reason("spec.valid", context({ spec: null }))).toBe("The task has no spec.");
    expect(reason("spec.valid", context({ spec: parseSpec("## Goal\n\ng") }))).toBe(
      "The spec is not valid: Missing section: ## Scope; Missing section: ## Proof criteria.",
    );
  });

  it("spec.frozen", () => {
    expect(run("spec.frozen", context()).ok).toBe(true);
    expect(reason("spec.frozen", withTask({ spec_frozen_hash: null }))).toBe(
      "The spec is not frozen.",
    );
  });

  it("worktree.present", () => {
    expect(run("worktree.present", context()).ok).toBe(true);
    expect(reason("worktree.present", withTask({ worktree_path: null }, { changeKey: null }))).toBe(
      NO_WORKTREE_REASON,
    );
  });

  it("gate.green", () => {
    expect(run("gate.green", context({ gate: gate(true) })).ok).toBe(true);
    expect(reason("gate.green", context({ gate: gate(true), changeKey: null }))).toBe(
      "task has no worktree",
    );
    expect(reason("gate.green", context())).toBe("No gate has run.");
    expect(reason("gate.green", context({ gate: gate(null) }))).toBe("The gate is still running.");
    expect(reason("gate.green", context({ gate: gate(false) }))).toBe(
      "The gate is red: lint, proofs.",
    );
    expect(reason("gate.green", context({ gate: gate(true, "older") }))).toBe(
      "The green gate ran on an earlier change.",
    );
  });

  it("proofs.complete", () => {
    expect(
      run("proofs.complete", context({ proofs: [proof("P1", true), proof("P2", true)] })).ok,
    ).toBe(true);
    expect(
      reason(
        "proofs.complete",
        context({ proofs: [proof("P1", false), proof("P2", true, "older")] }),
      ),
    ).toBe("P1 and P2 have no passing proof at the current change.");
    expect(reason("proofs.complete", context({ proofs: [proof("P1", true)] }))).toBe(
      "P2 has no passing proof at the current change.",
    );
    expect(reason("proofs.complete", context({ changeKey: null }))).toBe(NO_WORKTREE_REASON);
  });

  it("does not mistake an invalid or missing frozen spec for an empty proof requirement", () => {
    for (const spec of [parseSpec(SPEC.replace("## Goal\n\ng", "## Goal")), null]) {
      const ctx = context({ spec, criteria: [] });
      expect(run("proofs.complete", ctx).ok).toBe(false);
    }
    expect(reason("proofs.complete", context({ spec: null, criteria: [] }))).toBe(
      "The task has no spec.",
    );
    const unfrozen = withTask({ spec_frozen_hash: null }, { spec: null, criteria: [] });
    expect(run("proofs.complete", unfrozen).ok).toBe(true);
  });

  it("uses the latest command attempt at this change, ignoring unrelated keys and kinds", () => {
    const pass = proof("P1", true);
    const fail = proof("P1", false);
    const shot = proof("P2", true);
    const unrelated = [proof("P1", true, "other"), { ...shot, criterionId: "P1" }];
    expect(reason("proofs.complete", context({ proofs: [...unrelated, fail, pass, shot] }))).toBe(
      "P1 has no passing proof at the current change.",
    );
    expect(
      run("proofs.complete", context({ proofs: [proof("P1", false, "other"), pass, fail, shot] }))
        .ok,
    ).toBe(true);
  });

  it("requires a passing attachment of the specified kind and a current change", () => {
    const shot = proof("P2", true);
    const wrongKind: Proof = { ...shot, kind: "video" };
    const command = proof("P1", true);
    expect(reason("proofs.complete", context({ proofs: [command, wrongKind] }))).toBe(
      "P2 has no passing proof at the current change.",
    );
    const criterion = { id: "P2", kind: "screenshot", claim: "b" } as const;
    expect(passingProof(criterion, [proof("P2", false), shot], KEY)).toBe(true);
    expect(passingProof(criterion, [{ ...shot, changeKey: null }], null)).toBe(false);
  });

  it("review.submitted", () => {
    expect(
      run("review.submitted", context({ reviews: [review(1, "changes-requested", [])] })).ok,
    ).toBe(true);
    expect(reason("review.submitted", context())).toBe("No review has been submitted.");
  });

  it("review.approved", () => {
    const fixed = review(1, "changes-requested", [
      finding("R1-F1", "blocker", "fixed"),
      finding("R1-F2", "nit", null),
    ]);
    expect(run("review.approved", context({ reviews: [fixed, review(2, "approve", [])] })).ok).toBe(
      true,
    );
    expect(reason("review.approved", context())).toBe("No review has been submitted.");
    expect(reason("review.approved", context({ reviews: [review(2, "approve", []), fixed] }))).toBe(
      "All required findings are resolved, but a reviewer must still approve the current change.",
    );
    expect(
      reason("review.approved", context({ reviews: [review(1, "approve", [], "older")] })),
    ).toBe("The approval is for an earlier change.");
    const open = review(1, "changes-requested", [
      finding("R1-F1", "blocker", null),
      finding("R1-F2", "major", null),
      finding("R1-F3", "minor", null),
    ]);
    expect(reason("review.approved", context({ reviews: [open] }))).toBe(
      "Findings R1-F1 and R1-F2 have no resolution.",
    );
    expect(reason("review.approved", context({ reviews: [open, review(2, "approve", [])] }))).toBe(
      "Findings R1-F1 and R1-F2 have no resolution.",
    );
    expect(
      reason("review.approved", context({ reviews: [review(1, "approve", [])], changeKey: null })),
    ).toBe(NO_WORKTREE_REASON);
  });

  it("feedback.open and feedback.none", () => {
    expect(run("feedback.open", context({ feedback: [feedback(false)] })).ok).toBe(true);
    expect(reason("feedback.open", context({ feedback: [feedback(true)] }))).toBe(
      "There is no open feedback.",
    );
    expect(run("feedback.none", context({ feedback: [feedback(true)] })).ok).toBe(true);
    expect(reason("feedback.none", context({ feedback: [feedback(false)] }))).toBe(
      "1 feedback item is still open.",
    );
    expect(reason("feedback.none", context({ feedback: [feedback(false), feedback(false)] }))).toBe(
      "2 feedback items are still open.",
    );
  });

  it("pr.open and pr.merged", () => {
    const pr = (state: "open" | "merged" | "closed") =>
      withTask({ pr: { number: 4, url: "u", state } });
    expect(run("pr.open", pr("open")).ok).toBe(true);
    expect(reason("pr.open", pr("merged"))).toBe("No pull request is open.");
    expect(run("pr.merged", pr("merged")).ok).toBe(true);
    expect(reason("pr.merged", pr("closed"))).toBe("The pull request is not merged.");
    expect(reason("pr.merged", context())).toBe("The task has no pull request.");
  });

  it("actor.human", () => {
    expect(run("actor.human", context({ actor: "ui" })).ok).toBe(true);
    expect(run("actor.human", context({ actor: "cli" })).ok).toBe(true);
    expect(reason("actor.human", context({ actor: "agent" }))).toBe(
      "Only a human can take this step.",
    );
    expect(reason("actor.human", context({ actor: "plugin:x" }))).toBe(
      "Only a human can take this step.",
    );
  });

  it("correction.ruled", () => {
    expect(run("correction.ruled", context({ correctionRule: "lint rule no-foo" })).ok).toBe(true);
    expect(reason("correction.ruled", context())).toBe("The correction class has no rule yet.");
  });
});
