import type { AttentionRow, Board, BoardColumn, Card, StageDriver } from "@fctry/core";
import { CARD_FIXTURES, ago, makeCard } from "../cards/fixtures.ts";
import { DASHBOARD_FIXTURE } from "../home/fixtures.ts";

type StageInput = [id: string, title: string, card: string, driver: StageDriver | null];

function columns(stages: readonly StageInput[], cards: readonly Card[]): BoardColumn[] {
  return stages.map(([id, title, card, driver]) => ({
    stage: { id, title, card, driver, terminal: driver === null },
    cards: cards.filter((item) => item.stage === id),
  }));
}

function needsYou(area: Board["area"]): AttentionRow[] {
  return DASHBOARD_FIXTURE.needsYou.filter((row) => row.area === area);
}

const BUILD_STAGES: StageInput[] = [
  ["ready", "Ready", "ready", "human"],
  ["building", "Building", "working", "agent"],
  ["validating", "Validating", "gates", "system"],
  ["reviewing", "Reviewing", "findings", "agent"],
  ["pr", "PR", "pr", "agent"],
  ["merged", "Merged", "done", null],
];

const MERGED_TITLES = [
  "Event stream keep-alive",
  "Host header check on every route",
  "Artifacts stay inside their root",
  "Migrations run in one transaction",
  "Gate config from the main checkout",
];

/** 23 merged rows, newest first, so the Merged column shows 20 and `Show all`. */
const MERGED: Card[] = Array.from({ length: 23 }, (_, index) =>
  makeCard({
    id: `B-${String(52 - index)}`,
    title: MERGED_TITLES[index % MERGED_TITLES.length] ?? "Merged task",
    process: "core/build",
    stage: "merged",
    card: "done",
    status: "done",
    projectId: index % 3 === 0 ? "fctry" : "aletha",
    projectName: index % 3 === 0 ? "fctry" : "aletha",
    finishedAt: ago(180 + index * 290),
    enteredStageAt: ago(180 + index * 290),
    leadTimeHours: 6 + ((index * 7) % 40),
  }),
);

export const BUILD_BOARD_FIXTURE: Board = {
  area: "build",
  projectId: null,
  processes: [{ ref: "core/build", title: "Build" }],
  process: "core/build",
  summary: { needsYou: 3, inFlight: 9, finishedLast7Days: 12 },
  needsYou: needsYou("build"),
  columns: columns(BUILD_STAGES, [
    CARD_FIXTURES.ready,
    makeCard({
      id: "B-22",
      title: "Plugin views in the sidebar",
      process: "core/build",
      stage: "ready",
      card: "ready",
      projectId: "fctry",
      projectName: "fctry",
      startedAt: null,
      spec: { goal: null, criteria: 1, scopeGlobs: 1, valid: true, frozen: true },
    }),
    CARD_FIXTURES.working,
    CARD_FIXTURES.paused,
    CARD_FIXTURES.blocked,
    CARD_FIXTURES.stale,
    CARD_FIXTURES.gates,
    CARD_FIXTURES.gatesGreen,
    CARD_FIXTURES.findings,
    CARD_FIXTURES.escalated,
    CARD_FIXTURES.pr,
    CARD_FIXTURES.prPassing,
    ...MERGED,
  ]),
  actions: [],
};

export const REFINE_BOARD_FIXTURE: Board = {
  area: "refine",
  projectId: null,
  processes: [{ ref: "core/refine", title: "Refine" }],
  process: "core/refine",
  summary: { needsYou: 1, inFlight: 1, finishedLast7Days: 4 },
  needsYou: needsYou("refine"),
  columns: columns(
    [
      ["inbox", "Inbox", "ticket", "human"],
      ["grilling", "Grilling", "grill", "agent"],
      ["spec", "Spec", "spec", "human"],
      ["approved", "Approved", "done", null],
    ],
    [
      CARD_FIXTURES.ticket,
      makeCard({
        id: "F-6",
        title: "Escalation notifications",
        process: "core/refine",
        stage: "inbox",
        card: "ticket",
        projectId: "fctry",
        projectName: "fctry",
        startedAt: null,
        ticket: { source: "linear:FCT-12", title: "Escalation notifications", body: "" },
      }),
      CARD_FIXTURES.grill,
      CARD_FIXTURES.spec,
      makeCard({
        id: "F-1",
        title: "Retry on timeout",
        process: "core/refine",
        stage: "approved",
        card: "done",
        status: "done",
        finishedAt: ago(60 * 30),
        enteredStageAt: ago(60 * 30),
        leadTimeHours: 3,
      }),
    ],
  ),
  actions: [],
};

export const REVIEW_BOARD_FIXTURE: Board = {
  area: "review",
  projectId: "aletha",
  processes: [{ ref: "core/review", title: "Review" }],
  process: "core/review",
  summary: { needsYou: 0, inFlight: 1, finishedLast7Days: 0 },
  needsYou: [],
  columns: columns(
    [
      ["inbox", "Inbox", "ticket", "human"],
      ["reviewing", "Reviewing", "working", "agent"],
      ["triage", "Triage", "findings", "human"],
      ["posting", "Posting", "working", "agent"],
      ["posted", "Posted", "done", null],
    ],
    [
      makeCard({
        id: "R-4",
        title: "Add the herdr poll interval setting",
        process: "core/review",
        stage: "inbox",
        card: "ticket",
        startedAt: null,
        reviewPr: {
          number: 421,
          url: "https://github.com/acme/aletha/pull/421",
          title: "Add the herdr poll interval setting",
          author: "mira",
        },
      }),
      makeCard({
        id: "R-3",
        title: "Rework the review checklist",
        process: "core/review",
        stage: "reviewing",
        card: "working",
        agent: { label: "codex", harness: "codex", state: "working", herdrName: "fctry-r3-r" },
        agentAttached: true,
        enteredStageAt: ago(9),
        diff: { added: 312, removed: 88, files: 11 },
      }),
      makeCard({
        id: "R-2",
        title: "Session roles in the brief",
        process: "core/review",
        stage: "triage",
        card: "findings",
        review: {
          round: 1,
          maxRounds: 1,
          counts: { blocker: 0, major: 1, minor: 3, nit: 2 },
          answered: 0,
          total: 6,
        },
      }),
    ],
  ),
  actions: [],
};

const MAINTAIN_PROCESSES = [
  { ref: "core/maintain", title: "Maintain" },
  { ref: "core/improve", title: "Improve" },
];

export const MAINTAIN_BOARD_FIXTURE: Board = {
  area: "maintain",
  projectId: null,
  processes: MAINTAIN_PROCESSES,
  process: "core/maintain",
  summary: { needsYou: 1, inFlight: 2, finishedLast7Days: 5 },
  needsYou: needsYou("maintain"),
  columns: columns(
    [
      ["inbox", "Inbox", "bump", "human"],
      ["working", "Working", "working", "agent"],
      ["validating", "Validating", "gates", "system"],
      ["ready", "Mergeable", "pr", "human"],
      ["merged", "Merged", "done", null],
    ],
    [
      CARD_FIXTURES.bump,
      makeCard({
        id: "M-8",
        title: "Bump react from 19.3.1 to 20.0.0",
        process: "core/maintain",
        stage: "inbox",
        card: "bump",
        projectId: "fctry",
        projectName: "fctry",
        startedAt: null,
        update: { package: "react", from: "19.3.1", to: "20.0.0", semver: "major" },
        pr: {
          number: 81,
          url: "https://github.com/acme/fctry/pull/81",
          state: "open",
          ci: "failing",
          comments: null,
          checks: [],
          conflicts: false,
          behind: 0,
        },
      }),
      makeCard({
        id: "M-6",
        title: "Bump typescript from 6.0.2 to 6.1.0",
        process: "core/maintain",
        stage: "working",
        card: "working",
        agent: { label: "claude", harness: "claude-code", state: "working", herdrName: null },
        agentAttached: true,
        enteredStageAt: ago(18),
        diff: { added: 14, removed: 9, files: 3 },
      }),
      makeCard({
        id: "M-5",
        title: "Bump eslint from 10.0.0 to 10.1.0",
        process: "core/maintain",
        stage: "validating",
        card: "gates",
        gate: {
          runId: "g-m5-1",
          green: false,
          failed: ["lint"],
          running: null,
          lamps: [
            { id: "typecheck", state: "ok" },
            { id: "lint", state: "fail" },
            { id: "test", state: "ok" },
          ],
          finishedAt: ago(2),
        },
      }),
      makeCard({
        id: "M-4",
        title: "Bump zod from 4.1.0 to 4.2.0",
        process: "core/maintain",
        stage: "ready",
        card: "pr",
        attention: { source: "awaiting_human", reason: "Ready to merge" },
        projectId: "fctry",
        projectName: "fctry",
        pr: {
          number: 79,
          url: "https://github.com/acme/fctry/pull/79",
          state: "open",
          ci: "pending",
          comments: null,
          checks: [],
          conflicts: false,
          behind: 0,
        },
      }),
      makeCard({
        id: "M-2",
        title: "Bump prettier from 3.5.0 to 3.6.0",
        process: "core/maintain",
        stage: "merged",
        card: "done",
        status: "done",
        finishedAt: ago(60 * 50),
        enteredStageAt: ago(60 * 50),
        leadTimeHours: 1.5,
      }),
    ],
  ),
  actions: [],
};

/** The Improve process of the Maintain area, with one plugin card the UI does not know. */
export const IMPROVE_BOARD_FIXTURE: Board = {
  area: "maintain",
  projectId: null,
  processes: MAINTAIN_PROCESSES,
  process: "core/improve",
  summary: { needsYou: 0, inFlight: 0, finishedLast7Days: 0 },
  needsYou: [],
  columns: columns(
    [
      ["proposed", "Proposed", "ticket", "human"],
      ["working", "Working", "working", "agent"],
      ["validating", "Validating", "gates", "system"],
      ["enforced", "Enforced", "done", null],
    ],
    [
      makeCard({
        id: "I-1",
        title: "Enforce: missing-error-path-test",
        process: "core/improve",
        stage: "proposed",
        card: "ticket",
        startedAt: null,
        ticket: {
          source: "fctry:corrections",
          title: "Enforce: missing-error-path-test",
          body: "task:B-9/review:1/R1-F2 An error path named in the spec has no test. task:B-12/review:2/R2-F1 The conflict case of pause has no test.",
        },
      }),
      makeCard({
        id: "I-2",
        title: "Advisory for lodash",
        process: "core/improve",
        stage: "proposed",
        card: "dependabot-advisory",
        projectId: "fctry",
        projectName: "fctry",
        startedAt: null,
      }),
    ],
  ),
  actions: [],
};

/** A board with nothing on it: every column shows its empty sentence. */
export const EMPTY_BUILD_BOARD_FIXTURE: Board = {
  area: "build",
  projectId: "aletha",
  processes: [{ ref: "core/build", title: "Build" }],
  process: "core/build",
  summary: { needsYou: 0, inFlight: 0, finishedLast7Days: 0 },
  needsYou: [],
  columns: columns(BUILD_STAGES, []),
  actions: [],
};
