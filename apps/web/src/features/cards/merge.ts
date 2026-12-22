import type { Card, CiState, LampState } from "@fctry/core";
import { counted } from "./format.ts";

/** The process whose updates are merged from the board once nothing holds them back. */
export const MAINTAIN_PROCESS = "core/maintain";

type Pr = NonNullable<Card["pr"]>;

/** The lamp of a CI state, of the whole pull request or of one step. */
export const CI_LAMP: Readonly<Record<CiState, LampState>> = {
  passing: "ok",
  failing: "fail",
  pending: "run",
  unknown: "wait",
};

/**
 * One fact between a pull request and its merge. `problem` needs a repair, `open` is a step still
 * to take, `ci` stands for the CI steps, `unreported` is evidence the host has not given.
 */
export interface MergeFact {
  kind: "problem" | "ci" | "open" | "unreported";
  text: string;
}

const STATUS_HOLDS: Readonly<Record<Exclude<Card["status"], "active">, string>> = {
  paused: "Paused",
  needs_human: "Needs a human",
  done: "Finished",
  cancelled: "Cancelled",
};

const OPEN_CI_STATES = ["failing", "pending", "unknown"] as const;

/** The steps that are not passing by name (`test failing, e2e pending`), or the state of the whole. */
function ciText(pr: Pr): string {
  const parts = OPEN_CI_STATES.flatMap((state) => {
    const names = pr.checks.filter((check) => check.state === state).map((check) => check.name);
    if (names.length > 0) return [`${names.join(", ")} ${state}`];
    return pr.ci === state ? [`Checks ${state}`] : [];
  });
  return parts.join(", ");
}

/** What a pull request reports against its merge, with `comments` to address; empty when nothing. */
export function prFacts(pr: Pr, comments: number): MergeFact[] {
  if (pr.state !== "open") return [{ kind: "open", text: `Pull request ${pr.state}` }];
  const facts: MergeFact[] = [];
  if (pr.conflicts) facts.push({ kind: "problem", text: "Merge conflicts" });
  const ci = ciText(pr);
  if (ci !== "") facts.push({ kind: "ci", text: ci });
  if (pr.behind > 0) {
    facts.push({
      kind: "open",
      text: `${counted(pr.behind, "commit", "commits")} behind its base`,
    });
  }
  if (comments > 0) {
    facts.push({ kind: "open", text: `${counted(comments, "comment", "comments")} to address` });
  }
  return facts;
}

/**
 * What the local gate and the pull request of a Maintain update say against merging it. Missing
 * reports count only when nothing else does: anything unknown holds an update back.
 */
export function updateFacts(card: Card): MergeFact[] {
  const { gate, pr } = card;
  const facts: MergeFact[] = [];
  if (gate !== null && gate.green !== true) {
    facts.push(
      gate.green === false
        ? { kind: "problem", text: "Local gate failed" }
        : { kind: "open", text: "Local gate pending" },
    );
  }
  if (pr === null) return [...facts, { kind: "open", text: "No pull request reported" }];
  facts.push(...prFacts(pr, card.openFeedback + (pr.comments ?? 0)));
  if (facts.length > 0) return facts;
  if (pr.checks.length === 0) return [{ kind: "unreported", text: "No CI steps reported" }];
  if (pr.mergeable === true) return [];
  return [
    {
      kind: "unreported",
      text: pr.mergeable === false ? "Mergeability not confirmed" : "Mergeability not reported",
    },
  ];
}

/** Why the task itself is not up for a merge: its status, stage, agent or a question to the human. */
function taskHold(card: Card, stageTitle: string): string | null {
  if (card.status === "needs_human" && card.needsHumanReason !== null) {
    return card.needsHumanReason;
  }
  if (card.status !== "active") return STATUS_HOLDS[card.status];
  if (card.stage !== "inbox" && card.stage !== "ready") return `In ${stageTitle}`;
  if (card.paused !== null) return STATUS_HOLDS.paused;
  if (card.agent?.state === "blocked") return "Agent is waiting for input";
  if (card.stale) return "No agent attached";
  if (card.needsHumanReason !== null) return card.needsHumanReason;
  if (card.attention !== null && !(card.stage === "ready" && card.attention.mergePrompt)) {
    return card.attention.reason;
  }
  return null;
}

/**
 * Why an update cannot be merged as it is, in the words of the board; null when it can. Mergeable
 * means: active in the inbox or `Mergeable`, nothing waits on an agent or the human, an open pull
 * request that its host reported mergeable, CI passing with every step passing, no merge
 * conflicts, not behind its base and no feedback to address. Anything unknown holds it back.
 */
export function mergeHold(card: Card, stageTitle: string = card.stage): string | null {
  return taskHold(card, stageTitle) ?? updateFacts(card)[0]?.text ?? null;
}

/** The update can be merged as it is: see {@link mergeHold}. */
export function isMergeable(card: Card): boolean {
  return mergeHold(card) === null;
}
