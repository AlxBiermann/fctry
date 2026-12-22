import type { AttentionRow, Board, BoardColumn, Card, StageDriver, TaskSummary } from "@fctry/core";
import { CARD_FIXTURES, ago, makeCard } from "../cards/fixtures.ts";
import { DASHBOARD_FIXTURE } from "../home/fixtures.ts";

type StageInput = [id: string, title: string, card: string, driver: StageDriver | null];

/** Columns in the order of `board.get`: what needs the human first, then by priority. */
function columns(stages: readonly StageInput[], cards: readonly Card[]): BoardColumn[] {
  return stages.map(([id, title, card, driver]) => ({
    stage: { id, title, card, driver, terminal: driver === null },
    cards: cards
      .filter((item) => item.stage === id)
      .sort(
        (a, b) =>
          Number(b.attention !== null) - Number(a.attention !== null) || a.priority - b.priority,
      ),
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

/** 23 merged rows, newest first, so the Merged column shows 8 and `Show all`. */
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
      priority: 1,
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
    makeCard({
      ...CARD_FIXTURES.findings,
      agentAttached: true,
      agent: {
        label: "Reviewer",
        harness: "pi",
        state: "working",
        herdrName: null,
        runId: "run-12",
        run: { runtime: "pi", role: "reviewer", approval: false, since: ago(7) },
      },
    }),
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

const MAINTAIN_STAGES: StageInput[] = [
  ["inbox", "Inbox", "bump", "human"],
  ["working", "Working", "working", "agent"],
  ["validating", "Validating", "gates", "system"],
  ["ready", "Mergeable", "pr", "human"],
  ["merged", "Merged", "done", null],
];

const APPROVE_AND_MERGE = {
  plugin: "core",
  id: "approve-merge",
  title: "Approve and merge",
  via: "herdr",
  confirm: true,
} as const;

type Update = NonNullable<Card["update"]>;
type PrFacts = Partial<NonNullable<Card["pr"]>>;

interface UpdateInput extends Partial<Card> {
  id: string;
  projectId: string;
  stage: string;
  change: Update;
  /** What the pull request reports beyond the defaults; null for no pull request. */
  facts?: PrFacts | null;
}

/**
 * A dependency update in `stage`, titled the way Dependabot titles it. Its pull request has CI
 * passing, two passing steps, no conflicts and is up to date, but says nothing about
 * mergeability unless `facts` do: like a card from before the host reported it.
 */
function update({ id, projectId, stage, change, facts = {}, ...rest }: UpdateInput): Card {
  const number = 60 + Number(id.slice(2));
  return makeCard({
    id,
    title: `Bump ${change.package} from ${change.from} to ${change.to}`,
    process: "core/maintain",
    stage,
    card: MAINTAIN_STAGES.find(([candidate]) => candidate === stage)?.[2] ?? "bump",
    projectId,
    projectName: projectId,
    startedAt: stage === "inbox" ? null : ago(60 * 3),
    update: change,
    pr:
      facts === null
        ? null
        : {
            number,
            url: `https://github.com/acme/${projectId}/pull/${String(number)}`,
            state: "open",
            ci: "passing",
            comments: null,
            checks: [
              { name: "build", state: "passing" },
              { name: "test", state: "passing" },
            ],
            conflicts: false,
            behind: 0,
            ...facts,
          },
    ...rest,
  });
}

function npm(pkg: string, from: string, to: string, semver: Update["semver"]): Update {
  return { ecosystem: "npm", package: pkg, from, to, semver };
}

const VITEST = npm("vitest", "5.1.0", "5.2.0", "minor");
const REACT = npm("react", "19.3.1", "20.0.0", "major");
const ZOD = npm("zod", "4.1.0", "4.2.0", "minor");
const TYPESCRIPT = npm("typescript", "6.0.2", "6.1.0", "minor");
const CHECKOUT: Update = {
  ecosystem: "github_actions",
  package: "actions/checkout",
  from: "4.2.0",
  to: "5.0.0",
  semver: "major",
};
const PYTEST: Update = {
  ecosystem: "pip",
  package: "pytest",
  from: "8.3.0",
  to: "8.4.1",
  semver: "minor",
};
const ZOD_BREAKS = "The changelog lists a breaking change to refinements";
const ZOD_WAITS = "Waiting for the zod 4.2.1 fix";

/**
 * Dependency updates of three projects, so `Mergeable only` and `Group by` dependency have
 * something to sort: four can be merged as they are (M-4, M-7, M-12, M-16); every other open one
 * is held by one fact (CI, a step, conflicts, behind, feedback, unreported mergeability, a human,
 * a pause, its stage) or has no recorded update (M-21).
 */
const MAINTAIN_CARDS_FIXTURE: Card[] = [
  update({
    id: "M-7",
    projectId: "aletha",
    stage: "inbox",
    change: VITEST,
    facts: { number: 77, url: "https://github.com/acme/aletha/pull/77", mergeable: true },
    actions: [APPROVE_AND_MERGE],
  }),
  update({
    id: "M-12",
    projectId: "fctry",
    stage: "inbox",
    change: VITEST,
    facts: { mergeable: true },
    actions: [APPROVE_AND_MERGE],
  }),
  update({
    id: "M-14",
    projectId: "harbor",
    stage: "inbox",
    change: { ...VITEST, from: "5.0.2" },
    facts: { behind: 3, mergeable: true },
  }),
  update({
    id: "M-8",
    projectId: "fctry",
    stage: "inbox",
    change: REACT,
    facts: {
      ci: "failing",
      checks: [
        { name: "build", state: "failing" },
        { name: "test", state: "passing" },
      ],
      mergeable: true,
    },
  }),
  update({
    id: "M-15",
    projectId: "aletha",
    stage: "inbox",
    change: REACT,
    facts: { conflicts: true, mergeable: false },
  }),
  update({
    id: "M-16",
    projectId: "harbor",
    stage: "inbox",
    change: CHECKOUT,
    facts: { mergeable: true },
    actions: [APPROVE_AND_MERGE],
  }),
  update({ id: "M-17", projectId: "fctry", stage: "inbox", change: CHECKOUT }),
  update({
    id: "M-18",
    projectId: "aletha",
    stage: "inbox",
    change: ZOD,
    facts: { mergeable: true },
    status: "needs_human",
    needsHumanReason: ZOD_BREAKS,
    attention: { source: "needs_human", reason: ZOD_BREAKS },
  }),
  update({
    id: "M-19",
    projectId: "harbor",
    stage: "inbox",
    change: PYTEST,
    facts: {
      ci: "pending",
      checks: [
        { name: "lint", state: "passing" },
        { name: "test", state: "pending" },
      ],
    },
  }),
  update({
    id: "M-20",
    projectId: "aletha",
    stage: "inbox",
    change: npm("@types/node", "24.1.0", "24.3.0", "minor"),
    facts: {
      checks: [
        { name: "build", state: "passing" },
        { name: "e2e", state: "pending" },
      ],
      mergeable: true,
    },
  }),
  makeCard({
    id: "M-21",
    title: "Refresh the lockfile",
    process: "core/maintain",
    stage: "inbox",
    card: "bump",
    projectId: "fctry",
    projectName: "fctry",
    startedAt: null,
  }),
  update({
    id: "M-6",
    projectId: "fctry",
    stage: "working",
    change: TYPESCRIPT,
    facts: { mergeable: true },
    agent: { label: "claude", harness: "claude-code", state: "working", herdrName: null },
    agentAttached: true,
    enteredStageAt: ago(18),
    diff: { added: 14, removed: 9, files: 3 },
  }),
  update({
    id: "M-5",
    projectId: "aletha",
    stage: "validating",
    change: npm("eslint", "10.0.0", "10.1.0", "minor"),
    facts: null,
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
  update({
    id: "M-4",
    projectId: "fctry",
    stage: "ready",
    change: ZOD,
    facts: { mergeable: true },
    attention: { source: "awaiting_human", reason: "Ready to merge", mergePrompt: true },
    actions: [APPROVE_AND_MERGE],
  }),
  update({
    id: "M-22",
    projectId: "harbor",
    stage: "ready",
    change: TYPESCRIPT,
    facts: { mergeable: true },
    openFeedback: 1,
  }),
  update({
    id: "M-23",
    projectId: "harbor",
    stage: "ready",
    change: ZOD,
    facts: { mergeable: true },
    status: "paused",
    paused: { at: ago(95), summary: ZOD_WAITS, by: "mira" },
    attention: { source: "paused", reason: ZOD_WAITS },
  }),
  update({
    id: "M-3",
    projectId: "fctry",
    stage: "merged",
    change: { ...VITEST, from: "5.0.2", to: "5.1.0" },
    facts: { state: "merged", mergeable: false },
    status: "done",
    finishedAt: ago(60 * 30),
    enteredStageAt: ago(60 * 30),
    leadTimeHours: 2,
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
];

/** The `Needs you` row of a maintain card. */
function maintainRow(
  card: Card,
  source: AttentionRow["source"],
  reason: string,
  action: AttentionRow["action"],
): AttentionRow {
  return {
    source,
    taskId: card.id,
    stage: card.stage,
    projectId: card.projectId,
    projectName: card.projectName,
    area: "maintain",
    title: card.title,
    reason,
    since: ago(50),
    action,
  };
}

function maintainCard(id: string): Card {
  const card = MAINTAIN_CARDS_FIXTURE.find((candidate) => candidate.id === id);
  if (card === undefined) throw new Error(`No maintain fixture ${id}`);
  return card;
}

export const MAINTAIN_BOARD_FIXTURE: Board = {
  area: "maintain",
  projectId: null,
  processes: MAINTAIN_PROCESSES,
  process: "core/maintain",
  summary: { needsYou: 3, inFlight: 2, finishedLast7Days: 5 },
  needsYou: [
    maintainRow(maintainCard("M-18"), "needs_human", ZOD_BREAKS, "open"),
    maintainRow(maintainCard("M-4"), "awaiting_human", "Ready to merge", "open"),
    maintainRow(maintainCard("M-23"), "paused", ZOD_WAITS, "continue"),
  ],
  columns: columns(MAINTAIN_STAGES, MAINTAIN_CARDS_FIXTURE),
  actions: [],
};

/** A cancelled update of the Maintain process, for `Cancelled (1)` below the board. */
export const MAINTAIN_CANCELLED_FIXTURE: TaskSummary[] = [
  {
    id: "M-11",
    project_id: "aletha",
    kind: "maintain",
    process_id: "core/maintain",
    stage: "inbox",
    status: "cancelled",
    title: "Bump moment from 2.29.4 to 2.30.1",
    priority: 2,
    ticket: null,
    input: null,
    spec_frozen_hash: null,
    spec_frozen_at: null,
    worktree_path: null,
    branch: null,
    base_ref: null,
    pr: null,
    agent: null,
    fix_rounds: 0,
    red_rounds: 0,
    last_red_hash: null,
    needs_human_reason: null,
    parent_task_id: null,
    created_at: ago(60 * 72),
    updated_at: ago(60 * 20),
    started_at: null,
    finished_at: ago(60 * 20),
  },
];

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
