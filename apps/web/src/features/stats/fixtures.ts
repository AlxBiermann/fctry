import type { Stats } from "@fctry/core";

/** Thirty days over all projects; some figures have too few samples and are null. */
export const statsFixture: Stats = {
  projectId: null,
  days: 30,
  finishedPerDay: [
    { date: "2026-12-03", count: 1 },
    { date: "2026-12-04", count: 0 },
    { date: "2026-12-05", count: 3 },
    { date: "2026-12-06", count: 0 },
    { date: "2026-12-07", count: 2 },
    { date: "2026-12-08", count: 4 },
    { date: "2026-12-09", count: 2 },
  ],
  leadTime: [
    { process: "core/build", n: 9, p50Hours: 5.4, p90Hours: 31 },
    { process: "core/maintain", n: 4, p50Hours: null, p90Hours: null },
    { process: "core/refine", n: 6, p50Hours: 0.6, p90Hours: 52 },
  ],
  stageTime: [
    { process: "core/build", stage: "building", n: 14, medianHours: 2.2 },
    { process: "core/build", stage: "validating", n: 17, medianHours: 0.15 },
    { process: "core/build", stage: "reviewing", n: 11, medianHours: 0.7 },
    { process: "core/build", stage: "pr", n: 9, medianHours: 18 },
    { process: "core/refine", stage: "grilling", n: 3, medianHours: null },
  ],
  firstPassReviewRate: 0.56,
  meanFixRounds: 0.8,
  escalationRate: 0.12,
  redRate: [
    { check: "lint", runs: 42, rate: 0.31 },
    { check: "test", runs: 42, rate: 0.12 },
    { check: "proofs", runs: 42, rate: 0.19 },
    { check: "dependabot:audit", runs: 4, rate: null },
  ],
  pausesPerFinishedTask: 0.4,
  medianPausedHours: 3.5,
  proofCoverage: null,
};

/** A fresh project: nothing finished, nothing measured. */
export const emptyStatsFixture: Stats = {
  projectId: "fctry",
  days: 7,
  finishedPerDay: [
    { date: "2026-12-03", count: 0 },
    { date: "2026-12-04", count: 0 },
    { date: "2026-12-05", count: 0 },
    { date: "2026-12-06", count: 0 },
    { date: "2026-12-07", count: 0 },
    { date: "2026-12-08", count: 0 },
    { date: "2026-12-09", count: 0 },
  ],
  leadTime: [],
  stageTime: [],
  firstPassReviewRate: null,
  meanFixRounds: null,
  escalationRate: null,
  redRate: [],
  pausesPerFinishedTask: null,
  medianPausedHours: null,
  proofCoverage: null,
};

export const statsProjectsFixture = [
  { id: "aletha", name: "aletha" },
  { id: "fctry", name: "fctry" },
] as const;

/** Stage titles of the built-in processes in the fixture, keyed by process ref and stage id. */
export const stageTitlesFixture: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "core/build": {
    ready: "Ready",
    building: "Building",
    validating: "Validating",
    reviewing: "Reviewing",
    pr: "PR",
    merged: "Merged",
  },
  "core/refine": { inbox: "Inbox", grilling: "Grilling", spec: "Spec", approved: "Approved" },
};
