import { describe, expect, it } from "vitest";
import {
  changesRequestedSince,
  nextAfterGate,
  nextAfterReview,
  nextSentence,
} from "./flow-rules.ts";
import type { NextInput } from "./flow-rules.ts";
import { reportHash } from "./gate-report.ts";
import { processSchema } from "./schemas/process.ts";
import type { Review } from "./schemas/review.ts";

const LIMITS = { maxFixRounds: 2, maxRedRounds: 3 };

describe("nextAfterReview", () => {
  it("gives two fix rounds with the default limit and asks a human on the third request", () => {
    expect(nextAfterReview(1, LIMITS)).toEqual({ action: "fix", fixRounds: 1 });
    expect(nextAfterReview(2, LIMITS)).toEqual({ action: "fix", fixRounds: 2 });
    expect(nextAfterReview(3, LIMITS)).toEqual({
      action: "escalate",
      reason: "Review still requests changes after 2 fix rounds",
    });
  });

  it("follows a patched limit", () => {
    expect(nextAfterReview(2, { maxFixRounds: 1, maxRedRounds: 3 })).toEqual({
      action: "escalate",
      reason: "Review still requests changes after 1 fix rounds",
    });
  });
});

describe("changesRequestedSince", () => {
  const review = (round: number, verdict: Review["verdict"], createdAt: string): Review => ({
    id: `r${String(round)}`,
    taskId: "B-1",
    round,
    sessionId: "s",
    reviewer: "claude",
    verdict,
    changeKey: null,
    findings: [],
    createdAt,
  });
  const reviews = [
    review(1, "changes-requested", "2026-01-01T10:00:00.000Z"),
    review(2, "changes-requested", "2026-01-01T12:00:00.000Z"),
    review(3, "approve", "2026-01-01T13:00:00.000Z"),
    review(4, "changes-requested", "2026-01-01T14:00:00.000Z"),
  ];

  it("counts changes-requested reviews after the last reset", () => {
    expect(changesRequestedSince(reviews, null)).toBe(3);
    expect(changesRequestedSince(reviews, "2026-01-01T11:00:00.000Z")).toBe(2);
    expect(changesRequestedSince(reviews, "2026-01-01T14:00:00.000Z")).toBe(0);
  });
});

describe("nextAfterGate", () => {
  const base = {
    green: false,
    failedGuards: [],
    redRounds: 0,
    limits: LIMITS,
    reportHash: "h1",
    lastRedHash: null,
    failedIds: ["lint", "proofs"],
  };

  it("advances a green gate whose guards pass", () => {
    expect(nextAfterGate({ ...base, green: true, failedIds: [] })).toEqual({
      action: "advance",
    });
  });

  it("sends a red gate back and counts the round", () => {
    expect(nextAfterGate(base)).toEqual({
      action: "back",
      redRounds: 1,
      lastRedHash: "h1",
      escalate: null,
    });
  });

  it("names and hashes a green gate held back by guards by its failed guards", () => {
    const held = {
      ...base,
      green: true,
      failedIds: [],
      failedGuards: [{ id: "correction.ruled", reason: "The correction class has no rule yet." }],
    };
    const first = nextAfterGate(held);
    if (first.action !== "back") throw new Error("expected back");
    expect(first).toMatchObject({ redRounds: 1, escalate: null });
    expect(first.lastRedHash).not.toBe(base.reportHash);
    expect(first.lastRedHash).toBe(
      reportHash("correction.ruled: The correction class has no rule yet."),
    );
    expect(nextAfterGate({ ...held, redRounds: 1, lastRedHash: first.lastRedHash })).toEqual({
      action: "back",
      redRounds: 2,
      lastRedHash: first.lastRedHash,
      escalate: "Gate report did not change between rounds: correction.ruled",
    });
    expect(nextAfterGate({ ...held, redRounds: 2 })).toMatchObject({
      escalate: "Gate is still red after 3 rounds: correction.ruled",
    });
    const other = nextAfterGate({
      ...held,
      failedGuards: [
        { id: "proofs.complete", reason: "P1 has no passing proof at the current change." },
      ],
      lastRedHash: first.lastRedHash,
      redRounds: 1,
    });
    expect(other).toMatchObject({ escalate: null });
  });

  it("asks a human when the rounds reach the limit", () => {
    expect(nextAfterGate({ ...base, redRounds: 2, lastRedHash: "h0" })).toEqual({
      action: "back",
      redRounds: 3,
      lastRedHash: "h1",
      escalate: "Gate is still red after 3 rounds: lint, proofs",
    });
  });

  it("asks a human when the normalised report did not change", () => {
    expect(nextAfterGate({ ...base, redRounds: 1, lastRedHash: "h1" }).action).toBe("back");
    expect(nextAfterGate({ ...base, redRounds: 1, lastRedHash: "h1" })).toMatchObject({
      escalate: "Gate report did not change between rounds: lint, proofs",
    });
  });
});

const BUILD = processSchema.parse({
  schema: 1,
  id: "build",
  kind: "build",
  title: "Build",
  idPrefix: "B",
  worktree: "branch",
  limits: LIMITS,
  detailTabs: ["ticket"],
  stages: [
    { id: "ready", title: "Ready", card: "ready", skill: null, driver: "human" },
    { id: "building", title: "Building", card: "working", skill: "core/build", driver: "agent" },
    { id: "validating", title: "Validating", card: "gates", skill: null, driver: "system" },
    {
      id: "reviewing",
      title: "Reviewing",
      card: "findings",
      skill: "core/review",
      driver: "agent",
      role: "reviewer",
    },
    { id: "pr", title: "PR", card: "pr", skill: "core/ship", driver: "agent" },
    { id: "merged", title: "Merged", card: "done", skill: null, terminal: true },
  ],
  transitions: [
    { from: "ready", to: "building", guards: [] },
    { from: "building", to: "validating", guards: [] },
    { from: "validating", to: "reviewing", guards: [] },
    { from: "validating", to: "building", guards: [] },
    { from: "reviewing", to: "pr", guards: [] },
    { from: "reviewing", to: "building", guards: [] },
    { from: "pr", to: "building", guards: [] },
    { from: "pr", to: "merged", guards: ["pr.merged"] },
  ],
});

describe("nextSentence", () => {
  const input: NextInput = {
    process: BUILD,
    stage: "building",
    status: "active",
    role: "worker",
    fixRound: 0,
    needsHumanReason: null,
    failedChecks: [],
    openFindings: 0,
    openFeedback: 0,
    noHandover: false,
  };

  it("tells the worker to fix the findings of the current review round", () => {
    expect(nextSentence({ ...input, fixRound: 1, openFindings: 2 })).toBe(
      "Fix the findings of review round 1, then advance to validating.",
    );
  });

  it("puts failed gate checks before findings", () => {
    expect(nextSentence({ ...input, fixRound: 1, openFindings: 2, failedChecks: ["lint"] })).toBe(
      "Fix the failed gate checks lint, then advance to validating.",
    );
  });

  it("opens with the missing handover sentence", () => {
    expect(nextSentence({ ...input, noHandover: true })).toBe(
      "No handover was left. Inspect the worktree first. Follow the Building skill, then advance to validating.",
    );
  });

  it("covers reviewer, system, human, feedback and status cases", () => {
    expect(nextSentence({ ...input, stage: "reviewing", role: "reviewer" })).toBe(
      "Review the change without changing it and submit the findings with review_submit.",
    );
    expect(nextSentence({ ...input, stage: "validating" })).toBe(
      "Wait for the gate with gate_get wait=true.",
    );
    expect(nextSentence({ ...input, stage: "ready" })).toBe("Wait for a human to start this task.");
    expect(nextSentence({ ...input, stage: "pr", openFeedback: 1 })).toBe(
      "Address the open feedback; once the pull request is merged, report it with pr_set state merged.",
    );
    expect(nextSentence({ ...input, stage: "pr" })).toBe(
      "Follow the PR skill; once the pull request is merged, report it with pr_set state merged.",
    );
    expect(
      nextSentence({
        ...input,
        status: "needs_human",
        needsHumanReason: "Review still requests changes after 2 fix rounds",
      }),
    ).toBe("Wait for a human: Review still requests changes after 2 fix rounds.");
    expect(nextSentence({ ...input, stage: "merged", status: "done" })).toBe(
      "The task is done. Nothing is left to do.",
    );
  });
});
