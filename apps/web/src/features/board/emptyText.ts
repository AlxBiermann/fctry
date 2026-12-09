const GATE_RUNS = "The gate runs when an agent advances a task.";

/** Empty-column sentences of the built-in processes, keyed `<process>/<stage>`. */
const EMPTY_COLUMN_TEXT: Readonly<Record<string, string>> = {
  "core/build/ready":
    'Ready is empty. Create a build task with "fctry task create --kind build" or approve a spec in Refine.',
  "core/build/building": "Building is empty. Start a task from Ready.",
  "core/build/validating": `Validating is empty. ${GATE_RUNS}`,
  "core/build/reviewing": "Reviewing is empty. A task moves here when its gate is green.",
  "core/build/pr": "PR is empty. A task moves here when its review approves it.",
  "core/build/merged": "Merged is empty. A task lands here when its pull request is merged.",
  "core/refine/inbox":
    'Inbox is empty. Bring tickets in with /fctry:intake or "fctry task create --kind refine".',
  "core/refine/grilling": "Grilling is empty. Start a task from Inbox.",
  "core/refine/spec": "Spec is empty. A spec lands here when its interview is done.",
  "core/refine/approved": "Approved is empty. An approved spec becomes a build task in Ready.",
  "core/review/inbox":
    'Inbox is empty. Bring pull requests in with /fctry:intake or "fctry task create --kind review".',
  "core/review/reviewing": "Reviewing is empty. Start a review from Inbox.",
  "core/review/triage": "Triage is empty. Findings land here when a review is submitted.",
  "core/review/posting": "Posting is empty. Select findings in Triage to post them.",
  "core/review/posted": "Posted is empty. A review lands here once its findings are posted.",
  "core/maintain/inbox":
    'Inbox is empty. Bring dependency updates in with /fctry:intake or "fctry task create --kind maintain".',
  "core/maintain/working": "Working is empty. Start an update from Inbox.",
  "core/maintain/validating": `Validating is empty. ${GATE_RUNS}`,
  "core/maintain/ready": "Ready is empty. An update lands here when its gate is green.",
  "core/maintain/merged": "Merged is empty. An update lands here when its pull request is merged.",
  "core/improve/proposed":
    "Proposed is empty. A task is proposed when a correction class reaches two tasks.",
  "core/improve/working": "Working is empty. Start a proposed task.",
  "core/improve/validating": `Validating is empty. ${GATE_RUNS}`,
  "core/improve/enforced":
    "Enforced is empty. A rule lands here when its enforcer passes the gate.",
};

/** What an empty column says: the next step for built-in stages, `<Title> is empty.` otherwise. */
export function emptyColumnText(process: string, stage: { id: string; title: string }): string {
  return EMPTY_COLUMN_TEXT[`${process}/${stage.id}`] ?? `${stage.title} is empty.`;
}
