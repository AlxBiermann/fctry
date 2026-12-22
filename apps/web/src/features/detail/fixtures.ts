// Development and test fixtures for the task detail page. Every object here parses with the core
// schemas (see fixtures.test.tsx); nothing in production imports this file.
import {
  formatGateReport,
  freezeHash,
  parseSpec,
  sha256Hex,
  processSchema,
  type Area,
  type CheckStatus,
  type DiffFileEntry,
  type EventDataMap,
  type EventType,
  type FactoryEvent,
  type Finding,
  type GateCheckState,
  type GateRun,
  type GateView,
  type Handover,
  type Process,
  type Project,
  type Proof,
  type ProofList,
  type Review,
  type SpecView,
  type TaskDetail,
} from "@fctry/core";
import buildJson from "../../../../../plugins/core/processes/build.json" with { type: "json" };
import maintainJson from "../../../../../plugins/core/processes/maintain.json" with { type: "json" };
import refineJson from "../../../../../plugins/core/processes/refine.json" with { type: "json" };
import reviewJson from "../../../../../plugins/core/processes/review.json" with { type: "json" };
import fixJson from "../../../../../plugins/core/processes/fix.json" with { type: "json" };
import type { DecisionList, DetailTabData, DiffFile, DiffFiles } from "./types.ts";

/** The clock every fixture's ages are measured against. */
export const FIXTURE_NOW = Date.parse("2026-12-09T15:00:00.000Z");

const ago = (minutes: number) => new Date(FIXTURE_NOW - minutes * 60_000).toISOString();

const PROCESSES = {
  build: processSchema.parse({ ...buildJson, limits: { ...buildJson.limits, maxFixRounds: 2 } }),
  refine: processSchema.parse(refineJson),
  review: processSchema.parse(reviewJson),
  maintain: processSchema.parse(maintainJson),
  fix: processSchema.parse({ ...fixJson, limits: { ...fixJson.limits, maxFixRounds: 2 } }),
} satisfies Record<string, Process>;

const PROJECT: Project = {
  id: "aletha",
  name: "aletha",
  repoPath: "/Users/dev/aletha",
  defaultBranch: "main",
  harness: "claude",
  settings: {
    worktrees: true,
    autoLaunch: { reviewer: true, worker: false },
    agents: {},
    reviewRounds: 3,
  },
  createdAt: ago(60 * 24 * 30),
};

const CURRENT_KEY = "4f1c0e9a7d2b6c3e8f5a1b0d9c7e2f4a6b8d0c1e3f5a7b9c2d4e6f8a0b1c3d5e";
const OLD_KEY = "9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b";
const HEAD = "3e5f7a9c1b2d4f6a8c0e2b4d6f8a0c2e4b6d8f0a";

let eventId = 0;
function event<T extends EventType>(
  taskId: string,
  minutesAgo: number,
  type: T,
  data: EventDataMap[T],
  actor: FactoryEvent["actor"] = "agent",
): FactoryEvent {
  eventId += 1;
  return {
    id: eventId,
    ts: ago(minutesAgo),
    projectId: PROJECT.id,
    taskId,
    type,
    actor,
    data,
  } as FactoryEvent;
}

/** Newest first, as `task.get` returns them. */
const newestFirst = (events: FactoryEvent[]) => [...events].sort((a, b) => b.id - a.id);

function specView(taskId: string, markdown: string, frozenMinutesAgo: number | null): SpecView {
  const parsed = parseSpec(markdown);
  if (!parsed.ok)
    throw new Error(`fixture spec of ${taskId} is invalid: ${parsed.problems.join("; ")}`);
  return {
    taskId,
    markdown,
    hash: sha256Hex(markdown),
    valid: true,
    problems: [],
    spec: parsed.spec,
    frozenHash: frozenMinutesAgo === null ? null : freezeHash(parsed.spec.criteriaSection),
    frozenAt: frozenMinutesAgo === null ? null : ago(frozenMinutesAgo),
  };
}

const RETRY_SPEC = `## Goal

Retry a request three times on a timeout, then report the failure with its request id.

## Scope

- \`src/retry.ts\`
- \`src/retry.test.ts\`
- \`src/ui/ErrorBanner.tsx\`

## Proof criteria

- **P1** retry stops after three attempts: \`pnpm vitest run src/retry.test.ts\` exits 0
- **P2** the failure names the request id: \`node scripts/fail.mjs\` exits 1 and its output matches \`request id [0-9a-f]{8}\`
- **P3** (screenshot) the error banner shows the request id
- **P4** (video) the spinner stops after the third attempt

## Decisions

- Three attempts, no jitter: the upstream rate limit is per minute, not per second.
`;

const REFINE_SPEC = `## Goal

Let a human approve a plugin that runs code in the daemon from the Plugins page, with the files and their sha256 listed first.

## Scope

- \`packages/engine/src/modules/plugins/**\`
- \`apps/web/src/features/plugins/**\`

## Proof criteria

- **P1** an agent cannot enable a plugin with server code: \`pnpm vitest run packages/engine/src/modules/plugins\` exits 0
- **P2** (screenshot) the plugin page lists every code file with its sha256

## Glossary

- **Approval**: a human's consent that a plugin may run code in the daemon.
`;

function check(
  id: string,
  status: CheckStatus,
  durationMs: number | null,
  more: Partial<Pick<GateCheckState, "lines" | "fix" | "reason">> = {},
): GateCheckState {
  return {
    id,
    status,
    lines: more.lines ?? [],
    fix: more.fix ?? null,
    reason: more.reason ?? null,
    durationMs,
  };
}

function gateRun(
  taskId: string,
  id: string,
  startedMinutesAgo: number,
  checks: GateCheckState[],
): GateRun {
  const finished = checks.every((c) => c.status !== "run" && c.status !== "wait");
  const report = finished
    ? formatGateReport(
        checks.map((c) => ({
          id: c.id,
          status: c.status === "fail" ? "fail" : c.status === "skip" ? "skip" : "pass",
          lines: c.lines,
          fix: c.fix,
        })),
      )
    : null;
  return {
    id,
    taskId,
    trigger: "stage",
    startedAt: ago(startedMinutesAgo),
    finishedAt: finished ? ago(startedMinutesAgo - 2) : null,
    changeKey: CURRENT_KEY,
    head: HEAD,
    configSha: "c0ffee0000000000000000000000000000000000000000000000000000000000",
    green: finished ? checks.every((c) => c.status !== "fail") : null,
    checks,
    report,
  };
}

const LINT_FAIL = check("lint", "fail", 3100, {
  lines: [
    "src/retry.ts",
    "  14:3  error  'attempt' is never reassigned. Use 'const' instead  prefer-const",
    "  22:9  error  Unexpected any. Specify a different type          @typescript-eslint/no-explicit-any",
    "",
    "✖ 2 problems (2 errors, 0 warnings)",
  ],
  fix: "pnpm lint --fix",
});

const PROOFS_FAIL = check("proofs", "fail", 5400, {
  lines: [
    "✔ P1 retry stops after three attempts",
    "✖ P2 the failure names the request id: exit 1, output did not match /request id [0-9a-f]{8}/m",
    "✔ P3 the error banner shows the request id",
    "✖ P4 the spinner stops after the third attempt: no video at the current change",
  ],
});

const greenChecks = () => [
  check("typecheck", "pass", 4200),
  check("lint", "pass", 2900),
  check("test", "pass", 8100),
  check("docs-links", "skip", 0, { reason: "no changed file matches" }),
  check("proofs", "pass", 5200),
];

const redChecks = () => [
  check("typecheck", "pass", 4300),
  LINT_FAIL,
  check("test", "pass", 8400),
  check("docs-links", "skip", 0, { reason: "no changed file matches" }),
  PROOFS_FAIL,
];

function gateView(run: GateRun, earlier: GateRun[]): GateView {
  return {
    run,
    history: [run, ...earlier].map((r) => ({
      id: r.id,
      trigger: r.trigger,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      green: r.green,
      failed: r.checks.filter((c) => c.status === "fail").map((c) => c.id),
    })),
  };
}

function proof(
  taskId: string,
  id: string,
  more: Partial<Proof> & Pick<Proof, "kind" | "passed">,
): Proof {
  return {
    id,
    taskId,
    criterionId: null,
    claim: null,
    command: null,
    expectExit: null,
    expectOutput: null,
    exitCode: null,
    transcriptPath: null,
    artifactPath: null,
    mime: null,
    caption: null,
    changeKey: CURRENT_KEY,
    createdAt: ago(30),
    ...more,
  };
}

function retryProofs(taskId: string, spec: SpecView, passing: boolean): ProofList {
  const criteria = spec.spec?.criteria ?? [];
  return {
    criteria,
    changeKey: CURRENT_KEY,
    proofs: [
      proof(taskId, `${taskId}-pr4`, {
        kind: "video",
        passed: true,
        criterionId: "P4",
        claim: "the spinner stops after the third attempt",
        artifactPath: `artifacts/${taskId}/5b2e9d.webm`,
        mime: "video/webm",
        caption: "Three attempts, then the banner",
        changeKey: passing ? CURRENT_KEY : OLD_KEY,
        createdAt: ago(passing ? 25 : 180),
      }),
      proof(taskId, `${taskId}-pr3`, {
        kind: "screenshot",
        passed: true,
        criterionId: "P3",
        claim: "the error banner shows the request id",
        artifactPath: `artifacts/${taskId}/a1f3c7.png`,
        mime: "image/png",
        caption: "Error banner with request id 4be1c09a",
      }),
      proof(taskId, `${taskId}-pr2`, {
        kind: "command",
        passed: passing,
        criterionId: "P2",
        claim: "the failure names the request id",
        command: "node scripts/fail.mjs",
        expectExit: 1,
        expectOutput: "request id [0-9a-f]{8}",
        exitCode: 1,
        transcriptPath: `transcripts/${taskId}/${taskId}-pr2.txt`,
      }),
      proof(taskId, `${taskId}-pr1`, {
        kind: "command",
        passed: true,
        criterionId: "P1",
        claim: "retry stops after three attempts",
        command: "pnpm vitest run src/retry.test.ts",
        expectExit: 0,
        exitCode: 0,
        transcriptPath: `transcripts/${taskId}/${taskId}-pr1.txt`,
      }),
    ],
  };
}

/** The transcript of a fixture proof: P2 fails, every other command passes. */
export function fixtureTranscript(path: string): string {
  return path.endsWith("-pr2.txt")
    ? "$ node scripts/fail.mjs\nfetch https://api.example.com/orders timed out after 5000 ms\nattempt 1 of 3 failed\nattempt 2 of 3 failed\nattempt 3 of 3 failed\nError: request failed after 3 attempts\n    at fetchWithRetry (src/retry.ts:31:11)\nexit 1\n"
    : "$ pnpm vitest run src/retry.test.ts\n\n ✓ src/retry.test.ts (4 tests) 41ms\n\n Test Files  1 passed (1)\n      Tests  4 passed (4)\nexit 0\n";
}

const RETRY_DIFF = `diff --git a/src/retry.ts b/src/retry.ts
index 3b18e51..a6f20c4 100644
--- a/src/retry.ts
+++ b/src/retry.ts
@@ -8,7 +8,16 @@ import { log } from "./log.ts";
 export async function fetchWithRetry(url: string): Promise<Response> {
-  let attempt = 0;
-  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
-  return response;
+  const attempts = 3;
+  let last: unknown = null;
+  for (let attempt = 1; attempt <= attempts; attempt++) {
+    try {
+      return await fetch(url, { signal: AbortSignal.timeout(5000) });
+    } catch (error) {
+      last = error;
+      log(\`attempt \${attempt} of \${attempts} failed\`);
+    }
+  }
+  throw new RequestError(url, last);
 }
 
 export class RequestError extends Error {
`;

function diffFiles(): DiffFiles {
  return {
    worktree: true,
    mergeBase: "8d2c4b6a0e1f3a5c7e9b1d3f5a7c9e1b3d5f7a9c",
    changeKey: CURRENT_KEY,
    files: [
      { path: "src/retry.ts", status: "M", added: 12, removed: 3, binary: false },
      { path: "src/retry.test.ts", status: "A", added: 64, removed: 0, binary: false },
      { path: "src/ui/ErrorBanner.tsx", status: "M", added: 9, removed: 2, binary: false },
      { path: "test/fixtures/timeouts.json", status: "A", added: 2400, removed: 0, binary: false },
      { path: "docs/banner.png", status: "M", added: 0, removed: 0, binary: true },
      { path: "docs/logo.svg", status: "M", added: 2, removed: 2, binary: false },
    ],
  };
}

const retryDiff = (): DiffFile => ({
  path: "src/retry.ts",
  diff: RETRY_DIFF,
  lines: RETRY_DIFF.split("\n").length - 1,
});

/** A diff of 2400 added lines: the Changes tab shows 2000 and `Show whole diff`. */
function longDiff(): DiffFile {
  const lines = [
    "diff --git a/test/fixtures/timeouts.json b/test/fixtures/timeouts.json",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/test/fixtures/timeouts.json",
    "@@ -0,0 +1,2400 @@",
    ...Array.from(
      { length: 2400 },
      (_, i) => `+  { "attempt": ${String((i % 3) + 1)}, "ms": ${String(5000 + i)} },`,
    ),
  ];
  return {
    path: "test/fixtures/timeouts.json",
    diff: `${lines.join("\n")}\n`,
    lines: lines.length,
  };
}

/**
 * The diff of a fixture file, as `diff.file` would answer: the written one of `src/retry.ts`,
 * the long one, and for every other file lines made up to its counts.
 */
export function fixtureDiff(entry: DiffFileEntry): DiffFile {
  if (entry.path === "src/retry.ts") return retryDiff();
  if (entry.path === "test/fixtures/timeouts.json") return longDiff();
  const { path, added, removed } = entry;
  const created = entry.status === "A" || entry.status === "?";
  const deleted = entry.status === "D";
  const kept = !created && !deleted;
  const lines = [
    `diff --git a/${path} b/${path}`,
    ...(created ? ["new file mode 100644", "--- /dev/null"] : []),
    ...(deleted ? ["deleted file mode 100644"] : []),
    ...(created ? [] : [`--- a/${path}`]),
    deleted ? "+++ /dev/null" : `+++ b/${path}`,
    created
      ? `@@ -0,0 +1,${String(added)} @@`
      : deleted
        ? `@@ -1,${String(removed)} +0,0 @@`
        : `@@ -1,${String(removed + 2)} +1,${String(added + 2)} @@`,
    ...(kept ? [` // ${path}`] : []),
    ...Array.from({ length: removed }, (_, i) => `-  before(${String(i + 1)});`),
    ...Array.from({ length: added }, (_, i) => `+  after(${String(i + 1)});`),
    ...(kept ? [" // end", "\\ No newline at end of file"] : []),
  ];
  return { path, diff: `${lines.join("\n")}\n`, lines: lines.length };
}

/** 304 changed files across a monorepo: what an agent leaves behind after a wide refactoring. */
function manyDiffFiles(): DiffFiles {
  const group = (dir: string, extension: string, count: number, seed: number): DiffFileEntry[] =>
    Array.from({ length: count }, (_, i) => ({
      path: `${dir}/part-${String(i + 1).padStart(2, "0")}.${extension}`,
      status: i % 9 === 0 ? "A" : i % 13 === 5 ? "D" : "M",
      added: i % 13 === 5 ? 0 : 3 + ((seed * 31 + i * 17) % 90),
      removed: i % 9 === 0 ? 0 : 1 + ((seed * 13 + i * 7) % 40),
      binary: false,
    }));
  const features = ["board", "cards", "detail", "home", "improve", "launch", "plugins", "stats"];
  return {
    worktree: true,
    mergeBase: "8d2c4b6a0e1f3a5c7e9b1d3f5a7c9e1b3d5f7a9c",
    changeKey: CURRENT_KEY,
    files: [
      ...features.flatMap((name, seed) => group(`apps/web/src/features/${name}`, "tsx", 26, seed)),
      ...group("packages/core/src/schemas", "ts", 34, 11),
      ...group("packages/engine/src/modules/tasks", "ts", 40, 12),
      ...group("docs/adr", "md", 18, 13),
      { path: "package.json", status: "M", added: 3, removed: 3, binary: false },
      { path: "pnpm-lock.yaml", status: "M", added: 1840, removed: 1612, binary: false },
      { path: "docs/site/card-frame.png", status: "?", added: 0, removed: 0, binary: true },
      { path: "README.md", status: "M", added: 14, removed: 6, binary: false },
    ],
  };
}

function finding(
  id: string,
  severity: Finding["severity"],
  file: string,
  line: number | null,
  summary: string,
  resolution: string | null,
  post: boolean | null = null,
): Finding {
  return { id, severity, file, line, summary, resolution, post };
}

function review(
  taskId: string,
  round: number,
  verdict: Review["verdict"],
  findings: Finding[],
  minutesAgo: number,
): Review {
  return {
    id: `${taskId}-rv${String(round)}`,
    taskId,
    round,
    sessionId: `${taskId}-s-r${String(round)}`,
    reviewer: "codex",
    verdict,
    changeKey: CURRENT_KEY,
    findings,
    createdAt: ago(minutesAgo),
  };
}

const ROUND_1 = (taskId: string) =>
  review(
    taskId,
    1,
    "changes-requested",
    [
      finding(
        "R1-F1",
        "blocker",
        "src/retry.ts",
        31,
        "The last error is dropped; the RequestError loses its cause.",
        "fixed",
      ),
      finding(
        "R1-F2",
        "minor",
        "src/retry.test.ts",
        12,
        "The test sleeps 5 s per attempt; use fake timers.",
        "fixed",
      ),
    ],
    300,
  );

const ROUND_2 = (taskId: string) =>
  review(
    taskId,
    2,
    "changes-requested",
    [
      finding(
        "R2-F1",
        "major",
        "src/retry.ts",
        18,
        "An abort by the caller is retried like a timeout.",
        "fixed",
      ),
      finding(
        "R2-F2",
        "nit",
        "src/ui/ErrorBanner.tsx",
        null,
        "Sentence case in the banner title.",
        "wontfix: the title is a product name",
      ),
    ],
    160,
  );

const ROUND_3 = (taskId: string) =>
  review(
    taskId,
    3,
    "changes-requested",
    [
      finding(
        "R3-F1",
        "major",
        "src/retry.ts",
        24,
        "A non-timeout network error is still retried three times.",
        null,
      ),
      finding(
        "R3-F2",
        "minor",
        "src/retry.test.ts",
        40,
        "No test covers the caller abort.",
        "ticket:linear:ALE-212",
      ),
    ],
    40,
  );

const HANDOVER = (taskId: string, minutesAgo: number): Handover => ({
  id: `${taskId}-h1`,
  taskId,
  sessionId: `${taskId}-s1`,
  by: "claude",
  createdAt: ago(minutesAgo),
  body: {
    summary: "Retry loop and its tests are done; the error banner still shows the raw error.",
    done: ["fetchWithRetry retries three times on a timeout", "Unit tests with fake timers"],
    next: ["Show the request id in ErrorBanner", "Attach the screenshot for P3 with proof_attach"],
    openQuestions: ["Should a caller abort count as an attempt?"],
    files: ["src/retry.ts", "src/retry.test.ts", "src/ui/ErrorBanner.tsx"],
  },
  git: { branch: `fctry/${taskId.toLowerCase()}-retry-on-timeout`, head: HEAD, dirty: true },
  consumedAt: null,
});

interface TaskInit {
  id: string;
  process: Process;
  area: Area;
  stage: string;
  status: TaskDetail["status"];
  title: string;
  startedMinutesAgo: number | null;
  enteredStageMinutesAgo: number;
  next: string;
}

function task(init: TaskInit, more: Partial<TaskDetail> = {}): TaskDetail {
  const branch =
    init.process.worktree === "branch"
      ? `fctry/${init.id.toLowerCase()}-${init.title
          .toLowerCase()
          .replaceAll(/[^a-z0-9]+/g, "-")
          .replace(/-$/, "")}`
      : null;
  const worktree =
    init.process.worktree === "none" ? null : `/Users/dev/aletha-worktrees/${init.id}`;
  return {
    id: init.id,
    project_id: PROJECT.id,
    kind: init.process.kind,
    process_id: `core/${init.process.id}`,
    stage: init.stage,
    status: init.status,
    title: init.title,
    priority: 2,
    ticket: {
      source: "github:acme/aletha#212",
      url: "https://github.com/acme/aletha/issues/212",
      externalId: "212",
      title: init.title,
      body: "Requests to the orders API time out under load.\n\n- Retry **three times** on a timeout\n- Report the failure with the request id so support can find it",
      labels: ["bug", "api"],
    },
    input: null,
    spec_md: null,
    spec_frozen_hash: null,
    spec_frozen_at: null,
    worktree_path: worktree,
    branch,
    base_ref: worktree === null ? null : "main",
    pr: null,
    agent: { label: "claude", harness: "claude" },
    fix_rounds: 0,
    red_rounds: 0,
    last_red_hash: null,
    needs_human_reason: null,
    parent_task_id: null,
    created_at: ago(60 * 26),
    updated_at: ago(init.enteredStageMinutesAgo),
    started_at: init.startedMinutesAgo === null ? null : ago(init.startedMinutesAgo),
    finished_at: null,
    process: init.process,
    project: PROJECT,
    area: init.area,
    sessions: [],
    handovers: [],
    feedback: [],
    events: [],
    gate: null,
    reviewRound: 0,
    enteredStageAt: ago(init.enteredStageMinutesAgo),
    stale: false,
    agentAttached: false,
    next: `Follow the skill of the ${init.stage} stage, then call task_advance.`,
    humanNext: init.next,
    actions: [],
    eventCount: more.events?.length ?? 0,
    parent: null,
    children: [],
    attention: null,
    ...more,
  };
}

function buildTask(
  id: string,
  stage: string,
  status: TaskDetail["status"],
  title: string,
  next: string,
  more: Partial<TaskDetail>,
  entered = 20,
): TaskDetail {
  const spec = specView(id, RETRY_SPEC, 60 * 6);
  return task(
    {
      id,
      process: PROCESSES.build,
      area: "build",
      stage,
      status,
      title,
      startedMinutesAgo: 60 * 6,
      enteredStageMinutesAgo: entered,
      next,
    },
    {
      spec_md: spec.markdown,
      spec_frozen_hash: spec.frozenHash,
      spec_frozen_at: spec.frozenAt,
      ...more,
    },
  );
}

function buildData(id: string, more: Partial<DetailTabData> = {}): DetailTabData {
  const spec = specView(id, RETRY_SPEC, 60 * 6);
  return {
    spec,
    proofs: retryProofs(id, spec, false),
    diffFiles: diffFiles(),
    review: { taskId: id, rounds: [], maxRounds: 3 },
    ...more,
  };
}

export interface DetailFixture {
  id: string;
  label: string;
  task: TaskDetail;
  data: DetailTabData;
}

function needsHuman(): DetailFixture {
  const id = "B-14";
  const run = gateRun(id, "g-14-3", 70, greenChecks());
  const rounds = [ROUND_3(id), ROUND_2(id), ROUND_1(id)];
  const reason = "Review still requests changes after 3 review rounds";
  const events = [
    event(
      id,
      60 * 6,
      "task.created",
      {
        kind: "build",
        process: "core/build",
        stage: "ready",
        title: "Retry on timeout",
        parentTaskId: null,
      },
      "cli",
    ),
    event(id, 60 * 6, "spec.frozen", { hash: "f".repeat(64) }, "system"),
    event(id, 60 * 6, "task.stage_changed", { from: "ready", to: "building", forced: false }),
    event(id, 60 * 6, "session.started", {
      sessionId: `${id}-s1`,
      role: "worker",
      agentLabel: "claude",
    }),
    event(id, 300, "review.submitted", {
      reviewId: `${id}-rv1`,
      round: 1,
      verdict: "changes-requested",
      sessionId: `${id}-s-r1`,
    }),
    event(id, 160, "review.submitted", {
      reviewId: `${id}-rv2`,
      round: 2,
      verdict: "changes-requested",
      sessionId: `${id}-s-r2`,
    }),
    event(id, 68, "gate.finished", { runId: run.id, green: true, failed: [] }, "system"),
    event(
      id,
      68,
      "task.stage_changed",
      { from: "validating", to: "reviewing", forced: false },
      "system",
    ),
    event(id, 40, "review.submitted", {
      reviewId: `${id}-rv3`,
      round: 3,
      verdict: "changes-requested",
      sessionId: `${id}-s-r3`,
    }),
    event(id, 40, "task.needs_human", { reason }, "system"),
    event(id, 40, "task.status_changed", { from: "active", to: "needs_human" }, "system"),
  ];
  return {
    id: "needs-human",
    label: "Needs human",
    task: buildTask(
      id,
      "reviewing",
      "needs_human",
      "Retry on timeout",
      "A human decides how this task goes on.",
      {
        needs_human_reason: reason,
        attention: { source: "needs_human", reason, tab: "review" },
        fix_rounds: 2,
        reviewRound: 3,
        gate: run,
        events: newestFirst(events),
      },
      68,
    ),
    data: buildData(id, {
      gate: gateView(run, [
        gateRun(id, "g-14-2", 200, redChecks()),
        gateRun(id, "g-14-1", 320, greenChecks()),
      ]),
      review: { taskId: id, rounds, maxRounds: 3 },
      proofs: retryProofs(id, specView(id, RETRY_SPEC, 60 * 6), true),
    }),
  };
}

function ready(): DetailFixture {
  const id = "B-19";
  const spec = specView(id, RETRY_SPEC, null);
  const events = [
    event(
      id,
      90,
      "task.created",
      {
        kind: "build",
        process: "core/build",
        stage: "ready",
        title: "Retry on timeout",
        parentTaskId: "F-2",
      },
      "system",
    ),
  ];
  return {
    id: "ready",
    label: "Ready",
    task: buildTask(
      id,
      "ready",
      "active",
      "Retry the orders request on a timeout",
      "Start the build to freeze the proof criteria and create the worktree.",
      {
        spec_frozen_hash: null,
        spec_frozen_at: null,
        started_at: null,
        worktree_path: null,
        branch: null,
        base_ref: null,
        agent: null,
        parent_task_id: "F-2",
        parent: { id: "F-2", title: "Retry on timeout", area: "refine" },
        events: newestFirst(events),
      },
      90,
    ),
    data: buildData(id, {
      spec,
      proofs: { criteria: spec.spec?.criteria ?? [], proofs: [], changeKey: null },
      gate: { run: null, history: [] },
      diffFiles: { worktree: false, mergeBase: null, changeKey: null, files: [] },
    }),
  };
}

function stale(): DetailFixture {
  const id = "B-20";
  const events = [
    event(id, 60 * 3, "task.stage_changed", { from: "ready", to: "building", forced: false }, "ui"),
    event(id, 60 * 3, "session.started", {
      sessionId: `${id}-s1`,
      role: "worker",
      agentLabel: "claude",
    }),
    event(id, 95, "task.note", { text: "Retry loop written; tests next." }),
  ];
  return {
    id: "stale",
    label: "Stale",
    task: buildTask(
      id,
      "building",
      "active",
      "Show a retry count in the status line",
      "No agent attached.",
      { stale: true, events: newestFirst(events) },
      60 * 3,
    ),
    data: buildData(id, { gate: { run: null, history: [] } }),
  };
}

function manyFiles(): DetailFixture {
  const id = "B-21";
  const events = [
    event(id, 50, "task.stage_changed", { from: "ready", to: "building", forced: false }, "ui"),
    event(id, 50, "session.started", {
      sessionId: `${id}-s1`,
      role: "worker",
      agentLabel: "claude",
    }),
  ];
  return {
    id: "many-files",
    label: "Many files",
    task: buildTask(
      id,
      "building",
      "active",
      "Move every feature to the new card frame",
      "claude is working on Building.",
      { events: newestFirst(events) },
      50,
    ),
    data: buildData(id, { diffFiles: manyDiffFiles(), gate: { run: null, history: [] } }),
  };
}

function paused(): DetailFixture {
  const id = "B-15";
  const handover = HANDOVER(id, 125);
  const events = [
    event(id, 60 * 5, "task.stage_changed", { from: "ready", to: "building", forced: false }, "ui"),
    event(id, 60 * 5, "task.started", { sessionId: `${id}-s1`, role: "worker" }),
    event(id, 60 * 5, "session.started", {
      sessionId: `${id}-s1`,
      role: "worker",
      agentLabel: "claude",
    }),
    event(id, 180, "proof.recorded", {
      proofId: `${id}-pr1`,
      criterionId: "P1",
      kind: "command",
      passed: true,
    }),
    event(id, 125, "task.paused", { handoverId: handover.id, summary: handover.body.summary }),
    event(id, 125, "session.ended", { sessionId: `${id}-s1`, reason: "paused" }),
  ];
  return {
    id: "paused",
    label: "Paused",
    task: buildTask(
      id,
      "building",
      "paused",
      "Show the request id in the error banner",
      "Paused. Resume the agent to pick up the handover.",
      {
        handovers: [handover],
        attention: { source: "paused", reason: handover.body.summary, tab: "activity" },
        events: newestFirst(events),
      },
      60 * 5,
    ),
    data: buildData(id, { gate: { run: null, history: [] } }),
  };
}

function gateRunning(): DetailFixture {
  const id = "B-16";
  const run = gateRun(id, "g-16-1", 1, [
    check("typecheck", "pass", 4100),
    check("lint", "run", null),
    check("test", "wait", null),
    check("docs-links", "wait", null),
    check("proofs", "wait", null),
  ]);
  const events = [
    event(id, 2, "task.stage_changed", { from: "building", to: "validating", forced: false }),
    event(
      id,
      1,
      "gate.started",
      { runId: run.id, trigger: "stage", checks: run.checks.map((c) => c.id) },
      "system",
    ),
    event(
      id,
      1,
      "gate.check_finished",
      { runId: run.id, check: run.checks[0] ?? check("typecheck", "pass", 4100) },
      "system",
    ),
  ];
  return {
    id: "gate-running",
    label: "Gate running",
    task: buildTask(
      id,
      "validating",
      "active",
      "Cache the orders list for 30 seconds",
      "Gate running.",
      { gate: run, events: newestFirst(events) },
      2,
    ),
    data: buildData(id, { gate: gateView(run, []) }),
  };
}

function redGate(): DetailFixture {
  const id = "B-17";
  const run = gateRun(id, "g-17-2", 12, redChecks());
  const earlier = gateRun(id, "g-17-1", 95, [
    check("typecheck", "pass", 4000),
    LINT_FAIL,
    check("test", "pass", 8000),
    check("docs-links", "skip", 0, { reason: "no changed file matches" }),
    PROOFS_FAIL,
  ]);
  const events = [
    event(id, 96, "task.stage_changed", { from: "building", to: "validating", forced: false }),
    event(
      id,
      93,
      "gate.finished",
      { runId: earlier.id, green: false, failed: ["lint", "proofs"] },
      "system",
    ),
    event(
      id,
      93,
      "task.stage_changed",
      { from: "validating", to: "building", forced: false },
      "system",
    ),
    event(id, 13, "task.stage_changed", { from: "building", to: "validating", forced: false }),
    event(
      id,
      10,
      "gate.finished",
      { runId: run.id, green: false, failed: ["lint", "proofs"] },
      "system",
    ),
    event(
      id,
      10,
      "task.stage_changed",
      { from: "validating", to: "building", forced: false },
      "system",
    ),
  ];
  return {
    id: "red-gate",
    label: "Red gate",
    task: buildTask(
      id,
      "building",
      "active",
      "Retry on timeout with a request id",
      "claude is working on Building.",
      {
        gate: run,
        red_rounds: 2,
        fix_rounds: 1,
        reviewRound: 2,
        events: newestFirst(events),
      },
      10,
    ),
    data: buildData(id, {
      gate: gateView(run, [earlier]),
      review: { taskId: id, rounds: [ROUND_1(id)], maxRounds: 3 },
    }),
  };
}

function reviewing(): DetailFixture {
  const id = "B-18";
  const run = gateRun(id, "g-18-2", 30, greenChecks());
  const events = [
    event(id, 300, "review.submitted", {
      reviewId: `${id}-rv1`,
      round: 1,
      verdict: "changes-requested",
      sessionId: `${id}-s-r1`,
    }),
    event(id, 290, "finding.resolved", { findingId: "R1-F1", resolution: "fixed" }),
    event(
      id,
      28,
      "task.stage_changed",
      { from: "validating", to: "reviewing", forced: false },
      "system",
    ),
    event(id, 27, "session.started", {
      sessionId: `${id}-s-r2`,
      role: "reviewer",
      agentLabel: "codex",
    }),
  ];
  return {
    id: "reviewing",
    label: "Reviewing",
    task: buildTask(
      id,
      "reviewing",
      "active",
      "Retry on timeout",
      "codex is working on Reviewing.",
      {
        gate: run,
        fix_rounds: 1,
        reviewRound: 2,
        agent: { label: "codex", harness: "codex", state: "working" },
        events: newestFirst(events),
      },
      28,
    ),
    data: buildData(id, {
      gate: gateView(run, [gateRun(id, "g-18-1", 320, redChecks())]),
      review: { taskId: id, rounds: [ROUND_1(id)], maxRounds: 3 },
      proofs: retryProofs(id, specView(id, RETRY_SPEC, 60 * 6), true),
    }),
  };
}

function merged(): DetailFixture {
  const id = "B-12";
  const run = gateRun(id, "g-12-1", 60 * 8, greenChecks());
  const events = [
    event(id, 60 * 4, "pr.updated", { number: 413, state: "open", ci: "passing", comments: 0 }),
    event(id, 180, "pr.updated", { number: 413, state: "merged", ci: "passing", comments: 0 }),
    event(id, 180, "task.stage_changed", { from: "pr", to: "merged", forced: false }),
    event(id, 180, "task.note", { text: "Worktree removed." }, "system"),
  ];
  return {
    id: "merged",
    label: "Merged",
    task: buildTask(
      id,
      "merged",
      "done",
      "Log the request id on every failure",
      "This task is finished.",
      {
        gate: run,
        reviewRound: 1,
        pr: {
          number: 413,
          url: "https://github.com/acme/aletha/pull/413",
          state: "merged",
          ci: "passing",
          comments: 0,
        },
        worktree_path: null,
        finished_at: ago(180),
        events: newestFirst(events),
      },
      180,
    ),
    data: buildData(id, {
      gate: gateView(run, []),
      diffFiles: { worktree: false, mergeBase: null, changeKey: null, files: [] },
      review: {
        taskId: id,
        rounds: [
          review(
            id,
            1,
            "approve",
            [finding("R1-F1", "nit", "src/log.ts", 7, "Prefer a template literal.", null)],
            60 * 5,
          ),
        ],
        maxRounds: 3,
      },
      proofs: retryProofs(id, specView(id, RETRY_SPEC, 60 * 6), true),
    }),
  };
}

function refineSpec(): DetailFixture {
  const id = "F-3";
  const spec = specView(id, REFINE_SPEC, null);
  const decisions: DecisionList = [
    {
      id: "d3",
      taskId: id,
      kind: "adr",
      question: "Where is approval stored?",
      answer: "In the plugins table, reset when the sha256 of a code file changes.",
      ref: "docs/adr/0004-plugin-approval.md",
      recommended: null,
      createdAt: ago(50),
      answeredAt: ago(50),
    },
    {
      id: "d2",
      taskId: id,
      kind: "term",
      question: null,
      answer: "Approval: a human's consent that a plugin may run code in the daemon.",
      ref: "GLOSSARY.md",
      recommended: null,
      createdAt: ago(70),
      answeredAt: ago(70),
    },
    {
      id: "d1",
      taskId: id,
      kind: "decision",
      question: "Can an agent enable a skills-only plugin?",
      answer: "Yes. Only code, hooks and patches need a human.",
      ref: null,
      recommended: null,
      createdAt: ago(90),
      answeredAt: ago(90),
    },
  ];
  const events = [
    event(id, 120, "task.stage_changed", { from: "inbox", to: "grilling", forced: false }, "ui"),
    event(id, 90, "decision.added", { decisionId: "d1", kind: "decision" }),
    event(id, 70, "decision.added", { decisionId: "d2", kind: "term" }),
    event(id, 50, "decision.added", { decisionId: "d3", kind: "adr" }),
    event(id, 20, "spec.updated", { valid: true }),
    event(id, 20, "task.stage_changed", { from: "grilling", to: "spec", forced: false }),
  ];
  return {
    id: "refine-spec",
    label: "Refine spec",
    task: task(
      {
        id,
        process: PROCESSES.refine,
        area: "refine",
        stage: "spec",
        status: "active",
        title: "Plugin approval flow",
        startedMinutesAgo: 120,
        enteredStageMinutesAgo: 20,
        next: "Read the spec, then approve it or send it back to grilling.",
      },
      {
        spec_md: REFINE_SPEC,
        attention: {
          source: "awaiting_human",
          reason: "Spec is ready for your approval",
          tab: "spec",
        },
        events: newestFirst(events),
        agent: null,
        ticket: {
          source: "linear:ALE-198",
          title: "Plugin approval flow",
          body: "Agents should not be able to enable plugins that run code.",
          labels: ["security"],
        },
      },
    ),
    data: { spec, decisions },
  };
}

function reviewTriage(): DetailFixture {
  const id = "R-7";
  const round = review(
    id,
    1,
    "changes-requested",
    [
      finding(
        "R1-F1",
        "blocker",
        "src/auth/session.ts",
        88,
        "The session token is written to the log on refresh.",
        null,
        true,
      ),
      finding(
        "R1-F2",
        "major",
        "src/auth/session.ts",
        120,
        "A refresh failure leaves the old token in memory.",
        null,
        true,
      ),
      finding(
        "R1-F3",
        "minor",
        "src/auth/session.test.ts",
        31,
        "The test asserts on a log string instead of the state.",
        null,
        false,
      ),
      finding(
        "R1-F4",
        "nit",
        "src/auth/README.md",
        null,
        "The example uses the old option name.",
        null,
        null,
      ),
    ],
    15,
  );
  const events = [
    event(id, 60, "task.stage_changed", { from: "inbox", to: "reviewing", forced: false }, "ui"),
    event(id, 15, "review.submitted", {
      reviewId: round.id,
      round: 1,
      verdict: "changes-requested",
      sessionId: round.sessionId,
    }),
    event(id, 15, "task.stage_changed", { from: "reviewing", to: "triage", forced: false }),
  ];
  return {
    id: "review-triage",
    label: "Review triage",
    task: task(
      {
        id,
        process: PROCESSES.review,
        area: "review",
        stage: "triage",
        status: "active",
        title: "Refresh tokens without a reload",
        startedMinutesAgo: 60,
        enteredStageMinutesAgo: 15,
        next: "Choose the findings to post, then post the review.",
      },
      {
        ticket: null,
        attention: {
          source: "awaiting_human",
          reason: "Findings are ready to triage",
          tab: "review",
        },
        input: {
          pr: {
            number: 431,
            url: "https://github.com/acme/aletha/pull/431",
            title: "Refresh tokens without a reload",
            author: "mira",
            headRef: "mira/token-refresh",
            baseRef: "main",
          },
        },
        branch: "mira/token-refresh",
        events: newestFirst(events),
      },
    ),
    data: {
      review: { taskId: id, rounds: [round], maxRounds: 3 },
      diffFiles: {
        worktree: true,
        mergeBase: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
        changeKey: CURRENT_KEY,
        files: [
          { path: "src/auth/session.ts", status: "M", added: 48, removed: 17, binary: false },
          { path: "src/auth/session.test.ts", status: "M", added: 22, removed: 4, binary: false },
        ],
      },
    },
  };
}

/** The triage fixture after posting: the post choices are kept and shown read-only. */
function reviewPosted(): DetailFixture {
  const triage = reviewTriage();
  return {
    id: "review-posted",
    label: "Review posted",
    task: {
      ...triage.task,
      stage: "posted",
      status: "done",
      finished_at: ago(5),
      humanNext: "This task is finished.",
      attention: null,
    },
    data: triage.data,
  };
}

function maintainReady(): DetailFixture {
  const id = "M-4";
  const run = gateRun(id, "g-m4-1", 45, [
    check("typecheck", "pass", 4000),
    check("lint", "pass", 2800),
    check("test", "pass", 7900),
  ]);
  const events = [
    event(id, 90, "task.stage_changed", { from: "inbox", to: "working", forced: false }, "ui"),
    event(id, 46, "task.stage_changed", { from: "working", to: "validating", forced: false }),
    event(id, 43, "gate.finished", { runId: run.id, green: true, failed: [] }, "system"),
    event(
      id,
      43,
      "task.stage_changed",
      { from: "validating", to: "ready", forced: false },
      "system",
    ),
    event(id, 30, "pr.updated", { number: 52, state: "open", ci: "passing", comments: 0 }),
  ];
  return {
    id: "maintain-ready",
    label: "Maintain ready",
    task: task(
      {
        id,
        process: PROCESSES.maintain,
        area: "maintain",
        stage: "ready",
        status: "active",
        title: "Bump vitest from 5.1.2 to 5.2.0",
        startedMinutesAgo: 90,
        enteredStageMinutesAgo: 43,
        next: "Merge the pull request. The task finishes when the merge is reported.",
      },
      {
        ticket: null,
        attention: { source: "awaiting_human", reason: "Ready to merge", tab: "ticket" },
        input: {
          pr: {
            number: 52,
            url: "https://github.com/acme/aletha/pull/52",
            headRef: "dependabot/npm_and_yarn/vitest-5.2.0",
            author: "dependabot",
          },
          update: {
            ecosystem: "npm",
            package: "vitest",
            from: "5.1.2",
            to: "5.2.0",
            semver: "minor",
          },
        },
        pr: {
          number: 52,
          url: "https://github.com/acme/aletha/pull/52",
          state: "open",
          ci: "passing",
          comments: 0,
        },
        gate: run,
        events: newestFirst(events),
      },
    ),
    data: {
      gate: gateView(run, []),
      diffFiles: {
        worktree: true,
        mergeBase: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
        changeKey: CURRENT_KEY,
        files: [
          { path: "package.json", status: "M", added: 1, removed: 1, binary: false },
          { path: "pnpm-lock.yaml", status: "M", added: 38, removed: 36, binary: false },
        ],
      },
    },
  };
}

/** A build task cancelled in Ready: it can only be reopened. */
function cancelled(): DetailFixture {
  const base = ready();
  const id = "B-18";
  const events = [
    event(id, 30, "task.cancelled", { note: "Superseded by B-19." }, "ui"),
    event(id, 30, "task.status_changed", { from: "active", to: "cancelled" }, "ui"),
  ];
  return {
    id: "cancelled",
    label: "Cancelled",
    task: {
      ...base.task,
      id,
      status: "cancelled",
      title: "Retry every request on any error",
      parent: null,
      parent_task_id: null,
      finished_at: ago(30),
      updated_at: ago(30),
      humanNext: "Cancelled.",
      events: newestFirst(events),
      eventCount: events.length,
    },
    data: base.data,
  };
}

/** A build task in Ready without a spec: its start is guarded by `spec.frozen`. */
function readyWithoutSpec(): DetailFixture {
  const base = ready();
  const id = "B-22";
  return {
    id: "ready-no-spec",
    label: "Ready without spec",
    task: {
      ...base.task,
      id,
      title: "Cache the orders list",
      parent: null,
      parent_task_id: null,
      spec_md: null,
    },
    data: {
      ...base.data,
      spec: {
        taskId: id,
        markdown: null,
        hash: null,
        valid: false,
        problems: ["The task has no spec."],
        spec: null,
        frozenHash: null,
        frozenAt: null,
      },
      proofs: { criteria: [], proofs: [], changeKey: null },
    },
  };
}

/** A fix in its inbox: the fix starts without a spec, its agent writes one. */
function fixInbox(): DetailFixture {
  const id = "X-3";
  return {
    id: "fix-inbox",
    label: "Fix inbox",
    task: task(
      {
        id,
        process: PROCESSES.fix,
        area: "build",
        stage: "inbox",
        status: "active",
        title: "Orders page crashes on an empty cart",
        startedMinutesAgo: null,
        enteredStageMinutesAgo: 15,
        next: "Start the fix to create the worktree.",
      },
      { agent: null, worktree_path: null, branch: null, base_ref: null },
    ),
    data: { diffFiles: { worktree: false, mergeBase: null, changeKey: null, files: [] } },
  };
}

/** A refine interview with a question that waits for the human's answer. */
function refineQuestion(): DetailFixture {
  const base = refineSpec();
  const id = "F-5";
  const decisions: DecisionList = [
    {
      id: "d5",
      taskId: id,
      kind: "decision",
      question: "Does an approval survive a version bump without code changes?",
      answer: null,
      recommended: "Yes. Approval resets only when the sha256 of a code file changes.",
      ref: null,
      createdAt: ago(5),
      answeredAt: null,
    },
    ...(base.data.decisions ?? []).map((decision) => ({ ...decision, taskId: id })),
  ];
  return {
    id: "refine-question",
    label: "Refine question",
    task: {
      ...base.task,
      id,
      stage: "grilling",
      spec_md: null,
      agent: { label: "claude", harness: "claude" },
      humanNext: "claude is working on Grilling.",
      attention: {
        source: "awaiting_human",
        reason: "1 question waits for your answer",
        tab: "decisions",
      },
    },
    data: { decisions },
  };
}

/** One fixture per state the detail page distinguishes, across the four task kinds. */
export const DETAIL_FIXTURES: readonly DetailFixture[] = [
  ready(),
  needsHuman(),
  paused(),
  stale(),
  manyFiles(),
  gateRunning(),
  redGate(),
  reviewing(),
  merged(),
  refineSpec(),
  reviewTriage(),
  reviewPosted(),
  maintainReady(),
  cancelled(),
  readyWithoutSpec(),
  fixInbox(),
  refineQuestion(),
];
