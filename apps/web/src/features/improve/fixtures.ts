import type { Correction, CorrectionReport, ErrorRecord } from "@fctry/core";

export const correctionReportFixture: CorrectionReport = {
  due: [
    {
      class: "missing-test",
      occurrences: 4,
      tasks: 3,
      rule: null,
      improveTaskId: "I-2",
    },
  ],
  classes: [
    {
      class: "stale-docs",
      occurrences: 2,
      tasks: 2,
      rule: "lint rule docs/links-resolve",
      improveTaskId: "I-1",
    },
    {
      class: "missing-test",
      occurrences: 4,
      tasks: 3,
      rule: null,
      improveTaskId: "I-2",
    },
    {
      class: "unchecked-input",
      occurrences: 1,
      tasks: 1,
      rule: null,
      improveTaskId: null,
    },
    {
      class: "unclassified",
      occurrences: 3,
      tasks: 3,
      rule: null,
      improveTaskId: null,
    },
  ],
};

export const unclassifiedFixture: Correction[] = [
  {
    id: "c-9",
    date: "2026-12-09T14:12:00.000Z",
    projectId: "aletha",
    taskId: "B-14",
    class: "unclassified",
    source: "task:B-14/review:2/R2-F1",
    note: "The retry loop swallows the last timeout error instead of reporting it.",
    rule: null,
  },
  {
    id: "c-8",
    date: "2026-12-09T11:40:00.000Z",
    projectId: "aletha",
    taskId: "B-14",
    class: "unclassified",
    source: "task:B-14/escalation",
    note: "Review still requests changes after 2 fix rounds",
    rule: null,
  },
  {
    id: "c-7",
    date: "2026-12-08T16:05:00.000Z",
    projectId: "fctry",
    taskId: "B-9",
    class: "unclassified",
    source: "task:B-9/human",
    note: "Use the shared lamp component instead of a new square.",
    rule: null,
  },
];

export const errorsFixture: ErrorRecord[] = [
  {
    id: "e-4",
    ts: "2026-12-09T15:02:00.000Z",
    projectId: "aletha",
    taskId: "M-3",
    source: "plugin:dependabot",
    message: "Hook notify.mjs exited with code 1.",
    detail:
      "node hooks/notify.mjs\nError: SLACK_WEBHOOK is not set\n    at file:///plugins/dependabot/hooks/notify.mjs:4:9",
    resolvedAt: null,
  },
  {
    id: "e-3",
    ts: "2026-12-09T09:30:00.000Z",
    projectId: null,
    taskId: null,
    source: "herdr",
    message: "herdr is not reachable. Start herdr, then launch again.",
    detail: null,
    resolvedAt: null,
  },
  {
    id: "e-1",
    ts: "2026-12-07T10:00:00.000Z",
    projectId: "fctry",
    taskId: "B-6",
    source: "gate",
    message: "Gate runner crashed while running the check test.",
    detail: "spawn pnpm ENOENT",
    resolvedAt: "2026-12-07T10:20:00.000Z",
  },
];
