import type { Dashboard } from "@fctry/core";
import { ago } from "../cards/fixtures.ts";

const IDLE = { inFlight: 0, waiting: 0 };

/**
 * `dashboard.get` for `All projects`. The rows are deliberately not in Home's order, so the view
 * has to sort them: needs human, blocked, awaiting a human, paused.
 */
export const DASHBOARD_FIXTURE: Dashboard = {
  projectId: null,
  needsYou: [
    {
      source: "paused",
      taskId: "B-18",
      projectId: "aletha",
      projectName: "aletha",
      area: "build",
      title: "Board columns scroll on small screens",
      reason: "The column layout is done; the Merged rows are next.",
      since: ago(120),
      action: "continue",
    },
    {
      source: "awaiting_human",
      taskId: "F-2",
      projectId: "aletha",
      projectName: "aletha",
      area: "refine",
      title: "Stats over a sliding window",
      reason: "Spec is ready for your approval",
      since: ago(30),
      action: "open",
    },
    {
      source: "needs_human",
      taskId: "B-14",
      projectId: "aletha",
      projectName: "aletha",
      area: "build",
      title: "Retry on timeout for the herdr poll",
      reason: "Review still requests changes after 2 fix rounds",
      since: ago(15),
      action: "open",
    },
    {
      source: "blocked",
      taskId: "B-19",
      projectId: "fctry",
      projectName: "fctry",
      area: "build",
      title: "Copy field for launch prompts",
      reason: "Agent is waiting for input",
      since: ago(8),
      action: "open",
    },
    {
      source: "awaiting_human",
      taskId: "M-4",
      projectId: "fctry",
      projectName: "fctry",
      area: "maintain",
      title: "Bump zod from 4.1.0 to 4.2.0",
      reason: "Ready to merge",
      since: ago(50),
      action: "open",
    },
  ],
  areaCounts: { review: 1, refine: 1, build: 3, maintain: 1 },
  inFlight: [
    {
      projectId: "aletha",
      projectName: "aletha",
      cells: {
        review: { inFlight: 1, waiting: 1 },
        refine: { inFlight: 1, waiting: 2 },
        build: { inFlight: 4, waiting: 2 },
        maintain: { inFlight: 1, waiting: 0 },
      },
    },
    {
      projectId: "fctry",
      projectName: "fctry",
      cells: {
        review: IDLE,
        refine: { inFlight: 0, waiting: 1 },
        build: { inFlight: 2, waiting: 0 },
        maintain: { inFlight: 0, waiting: 3 },
      },
    },
  ],
  lastDays: {
    days: 7,
    merged: 12,
    medianLeadTimeHours: 26.5,
    firstPassReviewRate: 0.6,
    escalated: 2,
  },
  openErrors: 3,
};

/** A fresh factory: nothing needs the human, no project yet, nothing measured. */
export const EMPTY_DASHBOARD_FIXTURE: Dashboard = {
  projectId: null,
  needsYou: [],
  areaCounts: { review: 0, refine: 0, build: 0, maintain: 0 },
  inFlight: [],
  lastDays: {
    days: 7,
    merged: 0,
    medianLeadTimeHours: null,
    firstPassReviewRate: null,
    escalated: 0,
  },
  openErrors: 0,
};

/** One project added, no task yet. */
export const NO_TASK_DASHBOARD_FIXTURE: Dashboard = {
  ...EMPTY_DASHBOARD_FIXTURE,
  inFlight: [
    {
      projectId: "aletha",
      projectName: "aletha",
      cells: { review: IDLE, refine: IDLE, build: IDLE, maintain: IDLE },
    },
  ],
};
