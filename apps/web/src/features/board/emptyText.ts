import type { BoardColumn } from "@fctry/core";

type Stage = BoardColumn["stage"];

const GATE_RUNS = "The gate runs when an agent advances a task.";
const ON_GREEN = "A task moves here when its gate is green.";
const ON_APPROVED = "A task moves here when its review approves it.";
const ON_MERGED = "A task lands here when its pull request is merged.";

/** Empty-column sentences of the built-in processes, keyed `<process>/<stage>`. */
const EMPTY_COLUMN_TEXT: Readonly<Record<string, string>> = {
  "core/build/ready":
    "Ready is empty. Create a build task with New task or approve a spec in Refine.",
  "core/build/building": "Building is empty. Start a task from Ready.",
  "core/build/reviewing": `Reviewing is empty. ${ON_GREEN}`,
  "core/build/pr": `PR is empty. ${ON_APPROVED}`,
  "core/build/merged": `Merged is empty. ${ON_MERGED}`,
  "core/fix/inbox":
    "Inbox is empty. Report a defect with New task or bring them in with /fctry:intake.",
  "core/fix/fixing": "Fixing is empty. Start a task from Inbox.",
  "core/fix/reviewing": `Reviewing is empty. ${ON_GREEN}`,
  "core/fix/pr": `PR is empty. ${ON_APPROVED}`,
  "core/fix/merged": `Merged is empty. ${ON_MERGED}`,
  "core/refine/inbox":
    "Inbox is empty. Create a task with New task or bring tickets in with /fctry:intake.",
  "core/refine/grilling": "Grilling is empty. Start a task from Inbox.",
  "core/refine/spec": "Spec is empty. A spec lands here when its interview is done.",
  "core/refine/approved": "Approved is empty. An approved spec becomes a build task in Ready.",
  "core/review/inbox":
    "Inbox is empty. Add a pull request with New task or bring them in with /fctry:intake.",
  "core/review/reviewing": "Reviewing is empty. Start a review from Inbox.",
  "core/review/triage": "Triage is empty. Findings land here when a review is submitted.",
  "core/review/posting": "Posting is empty. Select findings in Triage to post them.",
  "core/review/posted": "Posted is empty. A review lands here once its findings are posted.",
  "core/maintain/inbox":
    "Inbox is empty. Add an update with New task or bring dependency updates in with /fctry:intake.",
  "core/maintain/working": "Working is empty. Start an update from Inbox.",
  "core/maintain/ready": "Mergeable is empty. An update lands here when its gate is green.",
  "core/maintain/merged": "Merged is empty. An update lands here when its pull request is merged.",
  "core/improve/proposed":
    "Proposed is empty. A task is proposed when a correction class reaches two tasks.",
  "core/improve/working": "Working is empty. Start a proposed task.",
  "core/improve/enforced":
    "Enforced is empty. A rule lands here when its enforcer passes the gate.",
};

/**
 * What an empty column says: the next step, through the UI where it has the action. Built-in
 * stages have their own sentence; any other stage gets one from its place in the process: the
 * first stage points to `New task`, a gate stage says when the gate runs, an agent stage after a
 * human one says where tasks are started, and the last stage says tasks land there when finished.
 */
export function emptyColumnText(process: string, stages: readonly Stage[], index: number): string {
  const stage = stages[index];
  if (stage === undefined) return "";
  const known = EMPTY_COLUMN_TEXT[`${process}/${stage.id}`];
  if (known !== undefined) return known;
  const empty = `${stage.title} is empty.`;
  const previous = stages[index - 1];
  if (previous === undefined) return `${empty} Create a task with New task.`;
  if (stage.driver === "system") return `${empty} ${GATE_RUNS}`;
  if (stage.terminal) return `${empty} A task lands here when it is finished.`;
  if (stage.driver === "agent" && previous.driver === "human") {
    return `${empty} Start a task from ${previous.title}.`;
  }
  return `${empty} A task moves here from ${previous.title}.`;
}
