#!/usr/bin/env node
// Fills a throwaway fctry home with demo data: two projects in temp git repositories with real
// diffs, and tasks in every stage and every status of every built-in process.
//
//   FCTRY_HOME=$(mktemp -d) node tools/seed.mjs
//
// Without FCTRY_HOME a temp home is created. Both the home and the repositories' directory are
// printed. Every task gets where it is through the command registry, as the actor that would
// move it there; only the clock is set back afterwards so ages, stale agents and stats look real.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { createEngine, modules, settled } from "../packages/engine/src/index.ts";

const ROOT = resolve(import.meta.dirname, "..");
const ASSETS = join(import.meta.dirname, "seed");
const HOUR = 3_600_000;

const home = process.env.FCTRY_HOME ?? realpathSync(mkdtempSync(join(tmpdir(), "fctry-home-")));
const reposDir = realpathSync(mkdtempSync(join(tmpdir(), "fctry-seed-repos-")));

// ---------------------------------------------------------------------------------------------
// Git and files
// ---------------------------------------------------------------------------------------------

/** Git with no global or system config, so signing and hooks of the machine do not interfere. */
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Seed",
  GIT_AUTHOR_EMAIL: "seed@example.com",
  GIT_COMMITTER_NAME: "Seed",
  GIT_COMMITTER_EMAIL: "seed@example.com",
};

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV }).trim();
}

function writeFiles(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

function commit(cwd, files, message) {
  writeFiles(cwd, files);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", message);
}

const gateConfig = {
  schema: 1,
  budgetSeconds: 1800,
  checks: [
    {
      id: "lint",
      run: "! grep -rn 'console.log' src",
      fix: "Remove the console.log calls from src.",
      files: ["src/**"],
    },
    {
      id: "test",
      run: "node test/run.mjs",
      fix: "Run node test/run.mjs and fix the failing assertion.",
    },
    {
      id: "e2e",
      run: "sh scripts/e2e.sh",
      fix: "Run sh scripts/e2e.sh and fix the failing flow.",
      files: ["e2e/**"],
    },
  ],
};

// The browser suite is simulated by a long sleep, so a task touching e2e/** stays in Validating
// with a running check while the demo is looked at.
const E2E_SCRIPT =
  "#!/bin/sh\n# Drives the end-to-end flows in a browser. Slow by design.\nsleep 1200\n";

function createRepo(name, files) {
  const repo = join(reposDir, name);
  git(reposDir, "init", "-q", "-b", "main", repo);
  commit(
    repo,
    {
      ...files,
      "scripts/e2e.sh": E2E_SCRIPT,
      "e2e/README.md": "End-to-end flows, one file per flow.\n",
      ".fctry/gate.json": `${JSON.stringify(gateConfig, null, 2)}\n`,
    },
    "Initial commit",
  );
  return repo;
}

const alethaRepo = createRepo("aletha", {
  "package.json": `${JSON.stringify({ name: "aletha", version: "0.4.0", type: "module" }, null, 2)}\n`,
  "README.md": "# aletha\n\nRetries for flaky calls.\n",
  "src/index.js": 'export { retry } from "./retry.js";\n',
  "src/retry.js": [
    "export async function retry(fn, { attempts = 3 } = {}) {",
    "  let last;",
    "  for (let n = 1; n <= attempts; n += 1) {",
    "    try {",
    "      return await fn(n);",
    "    } catch (error) {",
    "      last = error;",
    "    }",
    "  }",
    "  throw last;",
    "}",
    "",
  ].join("\n"),
  "test/run.mjs": [
    'import assert from "node:assert/strict";',
    'import { retry } from "../src/index.js";',
    "",
    "let calls = 0;",
    "const value = await retry(async (n) => {",
    "  calls += 1;",
    '  if (n < 3) throw new Error("flaky");',
    '  return "done";',
    "});",
    'assert.equal(value, "done");',
    "assert.equal(calls, 3);",
    'console.log("ok 2 checks");',
    "",
  ].join("\n"),
});

const storefrontRepo = createRepo("storefront", {
  "package.json": `${JSON.stringify(
    {
      name: "storefront",
      version: "1.2.0",
      type: "module",
      dependencies: { zod: "4.0.5" },
      devDependencies: {
        eslint: "9.30.0",
        playwright: "1.54.0",
        prettier: "3.5.3",
        vite: "7.1.2",
        vitest: "3.2.4",
      },
    },
    null,
    2,
  )}\n`,
  "README.md": "# storefront\n\nCart and checkout.\n",
  "src/index.js": 'export { total } from "./cart.js";\n',
  "src/cart.js": [
    "export function total(lines) {",
    "  return lines.reduce((sum, line) => sum + line.price * line.quantity, 0);",
    "}",
    "",
  ].join("\n"),
  "test/run.mjs": [
    'import assert from "node:assert/strict";',
    'import { total } from "../src/index.js";',
    "",
    "assert.equal(total([{ price: 250, quantity: 2 }]), 500);",
    "assert.equal(total([]), 0);",
    'console.log("ok 2 checks");',
    "",
  ].join("\n"),
});

/** Pull request branches the review and maintain tasks check out. */
function prBranch(repo, branch, files, message) {
  git(repo, "checkout", "-q", "-b", branch);
  commit(repo, files, message);
  git(repo, "checkout", "-q", "main");
}

// ---------------------------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------------------------

const engine = await createEngine({
  home,
  corePluginDir: join(ROOT, "plugins", "core"),
  modules,
});

async function call(name, input, actor = "agent") {
  try {
    const result = await engine.invoke(name, input, actor);
    await settled(engine);
    return result;
  } catch (error) {
    const reasons = Array.isArray(error?.reasons) ? `\n  ${error.reasons.join("\n  ")}` : "";
    throw new Error(
      `${name} ${JSON.stringify(input)}: ${error?.code ?? ""} ${error?.message}${reasons}`,
      {
        cause: error,
      },
    );
  }
}

function task(id) {
  const row = engine.store.tasks.get(id);
  if (row === null) throw new Error(`no task ${id}`);
  return row;
}

function expectAt(id, stage, status = "active") {
  const row = task(id);
  if (row.stage !== stage || row.status !== status) {
    const report = engine.store.gateRuns.latest(id)?.report ?? "no gate run";
    throw new Error(`${id} is ${row.stage}/${row.status}, expected ${stage}/${status}\n${report}`);
  }
  return row;
}

const WORKER = { label: "claude", harness: "claude" };
const REVIEWER = { label: "codex", harness: "codex" };

/** Clock changes applied after the engine closed: task id to its new end and span. */
const retimes = new Map();

// Everything below runs inside `seedTasks`, so a failure still closes the engine and kills the
// gate checks it started.
async function seedTasks() {
  await call("project.add", { path: alethaRepo, name: "Aletha", harness: "claude" }, "cli");
  await call("project.add", { path: storefrontRepo, name: "Storefront", harness: "claude" }, "cli");

  function spec(goal, scope, criteria) {
    return [
      "## Goal",
      goal,
      "",
      "## Scope",
      ...scope.map((glob) => `- \`${glob}\``),
      "",
      "## Proof criteria",
      ...criteria,
      "",
    ].join("\n");
  }

  const TESTS_PASS =
    "- **P1** the test suite passes: `node test/run.mjs` exits 0 and its output matches `^ok`";

  async function create(project, fields, actor = "cli") {
    const { id } = await call("task.create", { project, ...fields }, actor);
    return id;
  }

  let ticketNumber = 10;
  function ticket(repo, title, body, labels = []) {
    ticketNumber += 3;
    return {
      source: `github:alexb/${repo}#${String(ticketNumber)}`,
      url: `https://github.com/alexb/${repo}/issues/${String(ticketNumber)}`,
      externalId: String(ticketNumber),
      title,
      body,
      labels,
    };
  }

  /** A build task in `ready` with a valid spec. */
  function buildTask(project, title, goal, extraCriteria = []) {
    return create(project, {
      kind: "build",
      title,
      ticket: ticket(project, title, `${goal}\n\nReported by a user on the support channel.`, [
        "enhancement",
      ]),
      spec: spec(goal, ["src/**", "test/**"], [TESTS_PASS, ...extraCriteria]),
    });
  }

  /** Starts the worker and returns the worktree path. */
  async function startWorker(id) {
    const brief = await call("task.start", { id, agent: WORKER });
    return brief.task.worktree.path;
  }

  /** A real change on the task branch: a new module (revised in later rounds), exported from the index. */
  function change(worktree, slug, round = 1) {
    const name = slug.replace(/-(\w)/g, (_, c) => c.toUpperCase());
    const files = {
      [`src/${slug}.js`]: [
        `// ${slug}, revision ${String(round)}`,
        `export function ${name}(options = {}) {`,
        `  return { ...options, revision: ${String(round)} };`,
        "}",
        "",
      ].join("\n"),
    };
    if (round === 1) {
      const index = readFileSync(join(worktree, "src", "index.js"), "utf8");
      files["src/index.js"] = `${index}export { ${name} } from "./${slug}.js";\n`;
    }
    commit(
      worktree,
      files,
      round === 1 ? `Add ${slug}` : `Address review round ${String(round - 1)} of ${slug}`,
    );
  }

  /** Advances out of the agent stage and waits for the gate the move starts. */
  async function advanceThroughGate(id) {
    await call("task.advance", { id });
    await call("gate.get", { id, wait: true });
  }

  /** Advances into a stage whose gate check `e2e` keeps running, and leaves it running. */
  async function advanceIntoRunningE2e(id) {
    await call("task.advance", { id });
    for (let tries = 0; tries < 600; tries += 1) {
      const run = engine.store.gateRuns.latest(id);
      if (run?.checks.some((check) => check.id === "e2e" && check.status === "run")) return;
      await delay(50);
    }
    throw new Error(`${id}: the e2e check did not start`);
  }

  async function review(id, verdict, findings) {
    const brief = await call("task.start", { id, role: "reviewer", agent: REVIEWER });
    return call("review.submit", { id, sessionId: brief.sessionId, verdict, findings });
  }

  async function resolveAll(id, resolution = "fixed") {
    const view = await call("review.get", { id });
    for (const round of view.rounds) {
      for (const finding of round.findings) {
        if (finding.resolution === null) {
          await call("review.resolve", { id, finding: finding.id, resolution });
        }
      }
    }
  }

  const major = (file, line, summary) => ({ severity: "major", file, line, summary });
  const minor = (file, line, summary) => ({ severity: "minor", file, line, summary });
  const nit = (file, line, summary) => ({ severity: "nit", file, line, summary });
  const blocker = (file, line, summary) => ({ severity: "blocker", file, line, summary });

  /** Ready to reviewing with one worker change and a green gate. */
  async function toReviewing(id, slug) {
    const worktree = await startWorker(id);
    change(worktree, slug);
    await advanceThroughGate(id);
    expectAt(id, "reviewing");
    return worktree;
  }

  /** One requested-changes round: the reviewer asks, the worker fixes and passes the gate again. */
  async function fixRound(id, worktree, slug, round, findings) {
    await review(id, "changes-requested", findings);
    expectAt(id, "building");
    change(worktree, slug, round + 1);
    await resolveAll(id);
    await advanceThroughGate(id);
    expectAt(id, "reviewing");
  }

  async function merge(id, number, repo) {
    const url = `https://github.com/alexb/${repo}/pull/${String(number)}`;
    await call("pr.set", { id, number, url, state: "open", ci: "pending" });
    await call("pr.set", { id, number, url, state: "open", ci: "passing" });
    await call("pr.set", { id, number, url, state: "merged", ci: "passing" });
    expectAt(id, "merged", "done");
  }

  // ---------------------------------------------------------------------------------------------
  // Build
  // ---------------------------------------------------------------------------------------------

  // Ready.
  await buildTask(
    "aletha",
    "Retry on timeout",
    "Retry a call that timed out, up to the attempt limit.",
  );
  await buildTask(
    "aletha",
    "Jitter for backoff",
    "Spread retries of many clients with random jitter.",
  );

  // Building, no agent for hours: stale.
  {
    const id = await buildTask(
      "aletha",
      "Cap total retry time",
      "Stop retrying once a total time budget is spent.",
    );
    const worktree = await startWorker(id);
    change(worktree, "retry-budget");
    retimes.set(id, { endHoursAgo: 3, spanHours: 1 });
  }

  // Building after a red gate, with a fix line.
  {
    const id = await buildTask(
      "aletha",
      "Log retry attempts",
      "Report each attempt so slow calls can be traced.",
    );
    const worktree = await startWorker(id);
    commit(
      worktree,
      {
        "src/retry.js": [
          "export async function retry(fn, { attempts = 3 } = {}) {",
          "  let last;",
          "  for (let n = 1; n <= attempts; n += 1) {",
          "    try {",
          "      return await fn(n);",
          "    } catch (error) {",
          '      console.log("retry attempt failed", n);',
          "      last = error;",
          "    }",
          "  }",
          "  throw last;",
          "}",
          "",
        ].join("\n"),
      },
      "Log failed attempts",
    );
    await advanceThroughGate(id);
    expectAt(id, "building");
  }

  // Building, paused with a handover.
  {
    const id = await buildTask(
      "aletha",
      "Typed retry errors",
      "Throw a RetryError that carries every attempt's cause.",
    );
    const worktree = await startWorker(id);
    change(worktree, "retry-error");
    writeFiles(worktree, { "src/retry-error.js": "// work in progress: collect causes\n" });
    await call("task.pause", {
      cwd: worktree,
      handover: {
        summary:
          "RetryError exists; the causes are not collected yet and retry.js still throws the last error.",
        done: [
          "Added src/retry-error.js with the RetryError class",
          "Re-exported it from src/index.js",
        ],
        next: [
          "Collect each attempt's error in retry.js and throw a RetryError with them",
          "Add an assertion for the causes to test/run.mjs",
        ],
        openQuestions: ["Should RetryError extend AggregateError instead of Error?"],
        files: ["src/retry-error.js", "src/retry.js", "test/run.mjs"],
      },
    });
    expectAt(id, "building", "paused");
    retimes.set(id, { endHoursAgo: 2, spanHours: 1.5 });
  }

  // Validating with the e2e check still running.
  {
    const id = await buildTask(
      "aletha",
      "Retry flow end to end",
      "Cover the retry flow with a browser test.",
    );
    const worktree = await startWorker(id);
    change(worktree, "retry-flow");
    commit(
      worktree,
      { "e2e/retry.flow.txt": "open /demo\nclick Retry\nexpect Done\n" },
      "Add the retry flow",
    );
    await advanceIntoRunningE2e(id);
    expectAt(id, "validating");
  }

  // Reviewing, round 2, one of two findings answered.
  {
    const id = await buildTask(
      "aletha",
      "Abort signal support",
      "Stop retrying when the caller's AbortSignal fires.",
    );
    const worktree = await toReviewing(id, "abort-signal");
    await review(id, "changes-requested", [
      major("src/abort-signal.js", 2, "The signal is never checked between attempts."),
      minor("src/abort-signal.js", 3, "The options object is copied on every call."),
    ]);
    expectAt(id, "building");
    const view = await call("review.get", { id });
    const first = view.rounds[0].findings[0];
    await call("review.resolve", { id, finding: first.id, resolution: "fixed" });
    change(worktree, "abort-signal", 2);
    await advanceThroughGate(id);
    expectAt(id, "reviewing");
    await call("task.start", { id, role: "reviewer", agent: REVIEWER });
  }

  // Reviewing, escalated after three review rounds.
  {
    const id = await buildTask(
      "aletha",
      "Retry budget per host",
      "Share one retry budget between all calls to a host.",
    );
    const worktree = await toReviewing(id, "host-budget");
    await fixRound(id, worktree, "host-budget", 1, [
      blocker("src/host-budget.js", 2, "The budget is per call, not per host."),
      major("src/host-budget.js", 3, "Concurrent calls can overdraw the budget."),
    ]);
    await fixRound(id, worktree, "host-budget", 2, [
      major("src/host-budget.js", 3, "The budget never refills."),
    ]);
    await review(id, "changes-requested", [
      major("src/host-budget.js", 2, "Hosts are compared case-sensitively."),
      nit("src/host-budget.js", 1, "The comment names the old file."),
    ]);
    expectAt(id, "reviewing", "needs_human");
    retimes.set(id, { endHoursAgo: 1, spanHours: 6 });
  }

  // PR with green gate, approved review, command, screenshot and video proofs.
  {
    const id = await buildTask(
      "aletha",
      "Retry banner in the CLI",
      "Show a banner while a call is being retried.",
      [
        "- **P2** (screenshot) the banner shows the attempt and the limit",
        "- **P3** (video) the banner disappears once the call succeeds",
      ],
    );
    const worktree = await startWorker(id);
    change(worktree, "retry-banner");
    await call("proof.attach", {
      id,
      criterion: "P2",
      kind: "screenshot",
      path: join(ASSETS, "retry-banner.png"),
      caption: "Banner on the second of three attempts",
    });
    await call("proof.attach", {
      id,
      criterion: "P3",
      kind: "video",
      path: join(ASSETS, "retry-flow.mp4"),
      caption: "Retry, then success",
    });
    await advanceThroughGate(id);
    expectAt(id, "reviewing");
    await review(id, "approve", [
      nit("src/retry-banner.js", 1, "The comment repeats the file name."),
    ]);
    expectAt(id, "pr");
    await call("pr.set", {
      id,
      number: 58,
      url: "https://github.com/alexb/aletha/pull/58",
      state: "open",
      ci: "passing",
      comments: 0,
    });
  }

  // PR with failing CI and open comments.
  {
    const id = await buildTask(
      "storefront",
      "Free shipping threshold",
      "Waive shipping above a configurable cart total.",
    );
    await toReviewing(id, "free-shipping");
    await review(id, "approve", []);
    expectAt(id, "pr");
    await call("pr.set", {
      id,
      number: 412,
      url: "https://github.com/alexb/storefront/pull/412",
      state: "open",
      ci: "failing",
      comments: 2,
    });
    // The comments are only reported, not brought in as feedback, so the task stays in PR.
    if (expectAt(id, "pr").pr?.comments !== 2) throw new Error(`${id} lost its PR comments`);
  }

  // PR feedback sent it back to building.
  {
    const id = await buildTask(
      "aletha",
      "Respect Retry-After",
      "Wait as long as the server's Retry-After header asks.",
    );
    await toReviewing(id, "retry-after");
    await review(id, "approve", []);
    await call("pr.set", {
      id,
      number: 61,
      url: "https://github.com/alexb/aletha/pull/61",
      state: "open",
      ci: "pending",
      comments: 2,
    });
    await call("feedback.add", {
      id,
      items: [
        {
          source: "github:alexb/aletha#61 review",
          body: "Retry-After can also be an HTTP date, not only seconds.",
          file: "src/retry-after.js",
          line: 2,
        },
        {
          source: "github:alexb/aletha#61 review",
          body: "Cap the wait at the total retry budget.",
        },
      ],
    });
    expectAt(id, "building");
  }

  // Merged, some after a fix round, spread over the last week.
  const merged = [
    ["aletha", "Exponential backoff", "exp-backoff", 0],
    ["aletha", "Retry only idempotent methods", "idempotent-only", 1],
    ["storefront", "Round tax per line", "tax-per-line", 0],
    ["storefront", "Coupon expiry", "coupon-expiry", 1],
    ["aletha", "Max delay option", "max-delay", 0],
    ["storefront", "Cart total in cents", "total-cents", 0],
  ];
  for (const [index, [project, title, slug, rounds]] of merged.entries()) {
    const id = await buildTask(project, title, `${title}.`);
    const worktree = await toReviewing(id, slug);
    for (let round = 1; round <= rounds; round += 1) {
      await fixRound(id, worktree, slug, round, [
        major(`src/${slug}.js`, 2, "The default is not documented."),
      ]);
    }
    await review(id, "approve", []);
    await merge(id, 40 + index, project);
    retimes.set(id, { endHoursAgo: 3 + index * 26, spanHours: 4 + index * 5 });
  }

  // Cancelled.
  {
    const id = await buildTask(
      "aletha",
      "Drop Node 20 support",
      "Raise the engines field to Node 24.",
    );
    await call(
      "task.cancel",
      { id, note: "Node 20 users still depend on this release line." },
      "ui",
    );
    expectAt(id, "ready", "cancelled");
  }

  // ---------------------------------------------------------------------------------------------
  // Fix (a process of the Build area)
  // ---------------------------------------------------------------------------------------------

  /** A fix task in `inbox`: a ticket, no spec yet. */
  function fixTask(project, title, body, labels = ["bug"]) {
    return create(project, {
      process: "core/fix",
      title,
      ticket: ticket(project, title, body, labels),
    });
  }

  /**
   * Starts the worker, writes the spec whose `P1` is the reproduction and commits the
   * reproduction with the fix, as the fix skill does. Returns the worktree path.
   */
  async function reproduceAndFix(id, { goal, scope, repro, claim, files, message }) {
    const worktree = await startWorker(id);
    const markdown = spec(goal, scope, [
      `- **P1** ${claim}: \`${repro}\` exits 0`,
      TESTS_PASS.replace("**P1**", "**P2**"),
    ]);
    await call("spec.set", { id, markdown });
    commit(worktree, files, message);
    return worktree;
  }

  /** A reproduction test that imports `name` from the project's index and runs `lines`. */
  function reproTest(name, lines) {
    return [
      'import assert from "node:assert/strict";',
      `import { ${name} } from "../src/index.js";`,
      "",
      ...lines,
      "",
    ].join("\n");
  }

  // Inbox: a stack trace and a red CI job on main.
  await fixTask(
    "storefront",
    "Checkout crashes on a cart line without a price",
    [
      "Reported from production:",
      "",
      "```",
      "TypeError: Cannot read properties of undefined (reading 'price')",
      "    at src/cart.js:2:45",
      "    at Array.reduce (<anonymous>)",
      "    at total (src/cart.js:2:16)",
      "```",
    ].join("\n"),
  );
  await fixTask(
    "aletha",
    "CI is red on main: test",
    "The `test` job of the main branch fails since the last merge: `node test/run.mjs` exits 1 with `AssertionError: 2 !== 3`.",
    ["bug", "ci"],
  );

  // Fixing, the worker on it: reproduction and spec written, not yet advanced.
  {
    const id = await fixTask(
      "aletha",
      "retry swallows a TypeError from the callback",
      "A programming error in the callback is retried like a network error and only surfaces after every attempt.",
    );
    await reproduceAndFix(id, {
      goal: "retry rethrows a TypeError from the callback at once instead of retrying it.",
      scope: ["src/retry.js", "test/type-error.mjs"],
      repro: "node test/type-error.mjs",
      claim: "a TypeError is not retried",
      files: {
        "test/type-error.mjs": reproTest("retry", [
          "let calls = 0;",
          "await assert.rejects(",
          "  retry(async () => {",
          "    calls += 1;",
          '    throw new TypeError("bug");',
          "  }),",
          "  TypeError,",
          ");",
          "assert.equal(calls, 1);",
        ]),
      },
      message: "Reproduce: a TypeError from the callback is retried",
    });
    expectAt(id, "fixing");
  }

  // Validating with the e2e check running.
  {
    const id = await fixTask(
      "storefront",
      "Checkout flow skips the coupon step",
      "The end-to-end checkout flow goes straight from the cart to payment; the coupon step is never shown.",
    );
    await reproduceAndFix(id, {
      goal: "The checkout flow shows the coupon step between the cart and payment.",
      scope: ["e2e/checkout.flow.txt"],
      repro: "grep -q 'expect Coupon' e2e/checkout.flow.txt",
      claim: "the flow expects the coupon step",
      files: {
        "e2e/checkout.flow.txt": "open /cart\nclick Checkout\nexpect Coupon\nexpect Paid\n",
      },
      message: "Expect the coupon step in the checkout flow",
    });
    await advanceIntoRunningE2e(id);
    expectAt(id, "validating");
  }

  // Reviewing: green gate, the reviewer on it.
  {
    const id = await fixTask(
      "storefront",
      "Negative quantities lower the cart total",
      "A cart line with quantity -1 subtracts its price from the total instead of being refused.",
    );
    await reproduceAndFix(id, {
      goal: "total refuses a cart line with a negative quantity instead of subtracting it.",
      scope: ["src/cart.js", "test/negative-quantity.mjs"],
      repro: "node test/negative-quantity.mjs",
      claim: "a negative quantity is refused",
      files: {
        "src/cart.js": [
          "export function total(lines) {",
          "  return lines.reduce((sum, line) => {",
          '    if (line.quantity < 0) throw new RangeError("quantity must not be negative");',
          "    return sum + line.price * line.quantity;",
          "  }, 0);",
          "}",
          "",
        ].join("\n"),
        "test/negative-quantity.mjs": reproTest("total", [
          "assert.throws(() => total([{ price: 250, quantity: -1 }]), RangeError);",
        ]),
      },
      message: "Refuse negative quantities in total",
    });
    await advanceThroughGate(id);
    expectAt(id, "reviewing");
    await call("task.start", { id, role: "reviewer", agent: REVIEWER });
  }

  // PR with a passing CI.
  {
    const id = await fixTask(
      "aletha",
      "retry with attempts 0 resolves to undefined",
      "`retry(fn, { attempts: 0 })` never calls fn and resolves to undefined; it should refuse the option.",
    );
    await reproduceAndFix(id, {
      goal: "retry refuses an attempt limit below 1 instead of resolving to undefined.",
      scope: ["src/retry.js", "test/zero-attempts.mjs"],
      repro: "node test/zero-attempts.mjs",
      claim: "attempts 0 is refused",
      files: {
        "src/retry.js": [
          "export async function retry(fn, { attempts = 3 } = {}) {",
          '  if (attempts < 1) throw new RangeError("attempts must be at least 1");',
          "  let last;",
          "  for (let n = 1; n <= attempts; n += 1) {",
          "    try {",
          "      return await fn(n);",
          "    } catch (error) {",
          "      last = error;",
          "    }",
          "  }",
          "  throw last;",
          "}",
          "",
        ].join("\n"),
        "test/zero-attempts.mjs": reproTest("retry", [
          'await assert.rejects(retry(async () => "done", { attempts: 0 }), RangeError);',
        ]),
      },
      message: "Refuse an attempt limit below 1",
    });
    await advanceThroughGate(id);
    expectAt(id, "reviewing");
    await review(id, "approve", []);
    expectAt(id, "pr");
    await call("pr.set", {
      id,
      number: 64,
      url: "https://github.com/alexb/aletha/pull/64",
      state: "open",
      ci: "passing",
      comments: 0,
    });
  }

  // Merged.
  {
    const id = await fixTask(
      "storefront",
      "Cart total is NaN for a line without a quantity",
      "Lines added from the wishlist have no quantity, and the cart then shows NaN as its total.",
    );
    await reproduceAndFix(id, {
      goal: "total counts a cart line without a quantity once instead of returning NaN.",
      scope: ["src/cart.js", "test/missing-quantity.mjs"],
      repro: "node test/missing-quantity.mjs",
      claim: "a line without a quantity counts once",
      files: {
        "src/cart.js": [
          "export function total(lines) {",
          "  return lines.reduce((sum, line) => sum + line.price * (line.quantity ?? 1), 0);",
          "}",
          "",
        ].join("\n"),
        "test/missing-quantity.mjs": reproTest("total", [
          "assert.equal(total([{ price: 250 }]), 250);",
        ]),
      },
      message: "Count a line without a quantity once",
    });
    await advanceThroughGate(id);
    expectAt(id, "reviewing");
    await review(id, "approve", []);
    await merge(id, 418, "storefront");
    retimes.set(id, { endHoursAgo: 20, spanHours: 2 });
  }

  // ---------------------------------------------------------------------------------------------
  // Refine
  // ---------------------------------------------------------------------------------------------

  const REFINE_SPEC = (goal) =>
    spec(
      goal,
      ["src/**"],
      [TESTS_PASS, "- **P2** (screenshot) the policy table lists every endpoint"],
    );

  await create("aletha", {
    kind: "refine",
    title: "Retry policies per endpoint",
    ticket: ticket(
      "aletha",
      "Retry policies per endpoint",
      "Payments must never retry POSTs, search may retry anything. Today one policy covers every call.",
      ["design"],
    ),
  });

  async function grill(id, decisions) {
    await call("task.start", { id, agent: WORKER });
    for (const decision of decisions) await call("decision.add", { id, ...decision });
  }

  {
    const id = await create("aletha", {
      kind: "refine",
      title: "Circuit breaker",
      ticket: ticket(
        "aletha",
        "Circuit breaker",
        "Stop calling a host that fails every request for a while.",
        [],
      ),
    });
    await grill(id, [
      {
        kind: "decision",
        question: "Is the breaker per host or per endpoint?",
        answer: "Per host; endpoints share a connection pool.",
      },
      {
        kind: "decision",
        question: "What opens the breaker?",
        answer: "Five failures within 30 seconds.",
      },
      {
        kind: "term",
        question: "Half-open",
        answer: "Half-open: the state after the cool-down where one trial call is let through.",
      },
      {
        kind: "adr",
        question: "Keep breaker state in memory or in Redis?",
        answer: "In memory; a restart resets every breaker.",
        ref: "docs/adr/0003-breaker-state-in-memory.md",
      },
    ]);
    expectAt(id, "grilling");
  }

  {
    const id = await create("aletha", {
      kind: "refine",
      title: "Configurable backoff",
      ticket: ticket(
        "aletha",
        "Configurable backoff",
        "Let callers choose fixed, linear or exponential backoff.",
        [],
      ),
    });
    await grill(id, [
      {
        kind: "decision",
        question: "Which strategies ship?",
        answer: "Fixed, linear and exponential.",
      },
      { kind: "term", question: "Backoff", answer: "Backoff: the wait between two attempts." },
    ]);
    await call("spec.set", {
      id,
      markdown: REFINE_SPEC("Callers choose the backoff strategy per call."),
    });
    await call("task.advance", { id });
    expectAt(id, "spec");
  }

  {
    const id = await create("aletha", {
      kind: "refine",
      title: "Idempotency keys",
      ticket: ticket(
        "aletha",
        "Idempotency keys",
        "Retried POSTs must carry the same idempotency key.",
        [],
      ),
    });
    await grill(id, [
      {
        kind: "decision",
        question: "Who generates the key?",
        answer: "The client, once per logical request.",
      },
    ]);
    await call("spec.set", {
      id,
      markdown: REFINE_SPEC("Retried POSTs reuse one idempotency key."),
    });
    await call("task.advance", { id });
    await call("task.advance", { id, to: "approved" }, "ui");
    expectAt(id, "approved", "done");
  }

  // ---------------------------------------------------------------------------------------------
  // Review (pull requests of others)
  // ---------------------------------------------------------------------------------------------

  function reviewInput(number, title, headRef) {
    return {
      pr: {
        number,
        url: `https://github.com/alexb/storefront/pull/${String(number)}`,
        title,
        author: "mara",
        headRef,
        baseRef: "main",
      },
    };
  }

  const reviewPrs = [
    [41, "Cart totals with discounts", "mara/discount-totals"],
    [43, "Coupon codes", "mara/coupons"],
    [38, "Tax rounding", "mara/tax-rounding"],
    [36, "Checkout address form", "mara/address-form"],
    [35, "Currency formatting", "mara/currency"],
  ];
  for (const [, title, headRef] of reviewPrs) {
    prBranch(
      storefrontRepo,
      headRef,
      {
        [`src/${headRef.split("/")[1]}.js`]: `export function apply(lines) {\n  return lines.map((line) => ({ ...line }));\n}\n`,
        "src/cart.js": [
          "export function total(lines) {",
          "  // Totals are integers in cents.",
          "  return lines.reduce((sum, line) => sum + Math.round(line.price * line.quantity), 0);",
          "}",
          "",
        ].join("\n"),
      },
      title,
    );
  }

  async function reviewTask([number, title, headRef]) {
    return create("storefront", {
      kind: "review",
      title: `Review #${String(number)} ${title}`,
      input: reviewInput(number, title, headRef),
    });
  }

  /** Starts the reviewer, which checks the pull request head out in the detached worktree. */
  async function startReview(id, headRef) {
    const brief = await call("task.start", { id, agent: REVIEWER });
    git(brief.task.worktree.path, "checkout", "-q", "--detach", headRef);
    await call("task.update", { id, worktree: { branch: headRef, baseRef: "main" } });
    return brief;
  }

  const prFindings = [
    major("src/cart.js", 3, "Rounding each line changes totals that were exact before."),
    minor("src/cart.js", 2, "The comment should say where cents come from."),
    nit("src/cart.js", 1, "Name the reducer accumulator total."),
  ];

  await reviewTask(reviewPrs[0]);
  {
    const id = await reviewTask(reviewPrs[1]);
    await startReview(id, reviewPrs[1][2]);
    expectAt(id, "reviewing");
  }
  for (const [index, target] of [
    [2, "triage"],
    [3, "posting"],
    [4, "posted"],
  ]) {
    const id = await reviewTask(reviewPrs[index]);
    const brief = await startReview(id, reviewPrs[index][2]);
    const submitted = await call("review.submit", {
      id,
      sessionId: brief.sessionId,
      verdict: "changes-requested",
      findings: prFindings,
    });
    expectAt(id, "triage");
    if (target === "triage") continue;
    await call(
      "review.select",
      {
        id,
        findings: submitted.findings.map((finding) => ({
          id: finding.id,
          post: finding.severity !== "nit",
        })),
      },
      "ui",
    );
    await call("task.advance", { id }, "ui");
    expectAt(id, "posting");
    if (target === "posting") continue;
    await call("task.advance", { id });
    expectAt(id, "posted", "done");
  }

  // ---------------------------------------------------------------------------------------------
  // Maintain (dependency updates)
  // ---------------------------------------------------------------------------------------------

  const bumps = [
    ["zod", "4.0.5", "4.1.0", "minor", "dependencies"],
    ["vite", "7.1.2", "8.0.0", "major", "devDependencies"],
    ["vitest", "3.2.4", "3.2.5", "patch", "devDependencies"],
    ["playwright", "1.54.0", "1.55.0", "minor", "devDependencies"],
    ["prettier", "3.5.3", "3.6.0", "minor", "devDependencies"],
    ["eslint", "9.30.0", "9.31.0", "minor", "devDependencies"],
  ];
  const bumpTasks = [];
  for (const [index, [pkg, from, to, semver, field]] of bumps.entries()) {
    const headRef = `dependabot/npm_and_yarn/${pkg}-${to}`;
    const manifest = JSON.parse(git(storefrontRepo, "show", "main:package.json"));
    manifest[field][pkg] = to;
    prBranch(
      storefrontRepo,
      headRef,
      { "package.json": `${JSON.stringify(manifest, null, 2)}\n` },
      `Bump ${pkg} from ${from} to ${to}`,
    );
    const number = 420 + index;
    const url = `https://github.com/alexb/storefront/pull/${String(number)}`;
    const id = await create(
      "storefront",
      {
        kind: "maintain",
        title: `Bump ${pkg} from ${from} to ${to}`,
        input: {
          pr: { number, url, headRef, author: "dependabot[bot]" },
          update: { ecosystem: "npm", package: pkg, from, to, semver },
        },
      },
      "agent",
    );
    bumpTasks.push({ id, headRef, number, url });
  }

  async function startBump({ id, headRef }) {
    const brief = await call("task.start", { id, agent: WORKER });
    const worktree = brief.task.worktree.path;
    git(worktree, "checkout", "-q", "--detach", headRef);
    await call("task.update", { id, worktree: { branch: headRef, baseRef: "main" } });
    return worktree;
  }

  {
    // Inbox: one passing, one failing CI.
    const [ok, failing] = bumpTasks;
    await call("pr.set", {
      id: ok.id,
      number: ok.number,
      url: ok.url,
      state: "open",
      ci: "passing",
    });
    await call("pr.set", {
      id: failing.id,
      number: failing.number,
      url: failing.url,
      state: "open",
      ci: "failing",
      comments: 1,
    });
    // Working.
    await startBump(bumpTasks[2]);
    expectAt(bumpTasks[2].id, "working");
    // Validating with the e2e check running.
    {
      const worktree = await startBump(bumpTasks[3]);
      commit(
        worktree,
        { "e2e/checkout.flow.txt": "open /cart\nclick Checkout\nexpect Paid\n" },
        "Update the checkout flow for the new browser",
      );
      await advanceIntoRunningE2e(bumpTasks[3].id);
      expectAt(bumpTasks[3].id, "validating");
    }
    // Mergeable, and merged.
    for (const bump of bumpTasks.slice(4)) {
      await startBump(bump);
      await advanceThroughGate(bump.id);
      expectAt(bump.id, "ready");
      await call("pr.set", {
        id: bump.id,
        number: bump.number,
        url: bump.url,
        state: "open",
        ci: "passing",
      });
    }
    const last = bumpTasks[5];
    await call("pr.set", {
      id: last.id,
      number: last.number,
      url: last.url,
      state: "merged",
      ci: "passing",
    });
    expectAt(last.id, "merged", "done");
    retimes.set(last.id, { endHoursAgo: 20, spanHours: 2 });
  }

  // ---------------------------------------------------------------------------------------------
  // Improve: corrections, enforcers, errors
  // ---------------------------------------------------------------------------------------------

  const byTitle = (title) => engine.store.tasks.list().find((row) => row.title === title)?.id;

  await call("correction.add", {
    project: "aletha",
    source: "manual",
    note: "The agent edited .fctry/gate.json to make a check pass.",
  });
  await call("correction.add", {
    project: "storefront",
    source: "manual",
    note: "Prices were compared as floats in a test.",
  });
  await call("correction.add", {
    task: byTitle("Log retry attempts"),
    class: "no-console-in-src",
    source: "manual",
    note: "console.log left in src after debugging.",
  });
  await call("correction.add", {
    task: byTitle("Retry budget per host"),
    class: "no-console-in-src",
    source: "manual",
    note: "Debug output committed in src/host-budget.js.",
  });

  function improveTask(cls, project = "aletha") {
    return create(project, {
      process: "core/improve",
      title: `Enforce: ${cls}`,
      input: { class: cls },
      ticket: {
        source: "manual",
        title: `Enforce: ${cls}`,
        body: `Corrections of class ${cls} keep coming back. Add an enforcer at the lowest layer that can hold it.`,
      },
    });
  }

  for (const cls of [
    "unbounded-retry",
    "flaky-timer-test",
    "missing-changelog",
    "unchecked-json-parse",
  ]) {
    await call("correction.add", {
      project: "aletha",
      class: cls,
      source: "manual",
      note: `Seen again: ${cls}.`,
    });
  }

  // Proposed.
  expectAt(await improveTask("unbounded-retry"), "proposed");
  // Working.
  {
    const id = await improveTask("flaky-timer-test");
    const worktree = await startWorker(id);
    commit(
      worktree,
      { "test/timers.mjs": "// Fake timers for every retry test.\nexport const now = () => 0;\n" },
      "Add fake timers",
    );
    expectAt(id, "working");
  }
  // Validating with the e2e check running.
  {
    const id = await improveTask("missing-changelog");
    const worktree = await startWorker(id);
    commit(
      worktree,
      { "e2e/changelog.flow.txt": "open /changelog\nexpect latest release\n" },
      "Check the changelog page",
    );
    await advanceIntoRunningE2e(id);
    expectAt(id, "validating");
  }
  // Enforced: the rule is recorded and the gate is green.
  {
    const id = await improveTask("unchecked-json-parse");
    const worktree = await startWorker(id);
    commit(
      worktree,
      {
        "test/json-parse.mjs":
          "// Fails when src calls JSON.parse without a schema.\nexport const rule = /JSON\\.parse\\(/;\n",
      },
      "Add the JSON.parse check",
    );
    await call("correction.rule", {
      class: "unchecked-json-parse",
      rule: "test/json-parse.mjs fails on JSON.parse in src without a schema",
    });
    await advanceThroughGate(id);
    expectAt(id, "enforced", "done");
    retimes.set(id, { endHoursAgo: 30, spanHours: 3 });
  }

  // An open error.
  {
    const id = byTitle("Cap total retry time");
    const input = {
      task: id,
      message: "git push was rejected: the remote has commits the branch does not have.",
      detail: `! [rejected] ${task(id).branch} -> ${task(id).branch} (fetch first)`,
    };
    await call("error.report", input);
  }
}

try {
  await seedTasks();
} finally {
  await settled(engine);
  await engine.close();
}

// ---------------------------------------------------------------------------------------------
// Clock: move each retimed task's history so it ends `endHoursAgo` and spans `spanHours`.
// ---------------------------------------------------------------------------------------------

const TASK_COLUMNS = [
  ["events", "task_id", ["ts"]],
  ["sessions", "task_id", ["started_at", "ended_at"]],
  ["handovers", "task_id", ["created_at", "consumed_at"]],
  ["gate_runs", "task_id", ["started_at", "finished_at"]],
  ["proofs", "task_id", ["created_at"]],
  ["reviews", "task_id", ["created_at"]],
  ["feedback", "task_id", ["created_at", "resolved_at"]],
  ["decisions", "task_id", ["created_at"]],
  ["corrections", "task_id", ["date"]],
  ["errors", "task_id", ["ts"]],
  ["tasks", "id", ["spec_frozen_at", "created_at", "updated_at", "started_at", "finished_at"]],
];

const db = new DatabaseSync(join(home, "fctry.db"));
const now = Date.now();
db.exec("BEGIN");
for (const [taskId, { endHoursAgo, spanHours }] of retimes) {
  const cells = [];
  for (const [table, key, columns] of TASK_COLUMNS) {
    for (const column of columns) {
      const rows = db
        .prepare(
          `SELECT rowid AS rid, ${column} AS value FROM ${table} WHERE ${key} = ? AND ${column} IS NOT NULL`,
        )
        .all(taskId);
      for (const row of rows)
        cells.push({ table, column, rid: row.rid, ms: Date.parse(row.value) });
    }
  }
  const first = Math.min(...cells.map((cell) => cell.ms));
  const last = Math.max(...cells.map((cell) => cell.ms));
  const end = now - endHoursAgo * HOUR;
  const scale = (spanHours * HOUR) / Math.max(1, last - first);
  for (const cell of cells) {
    const value = new Date(Math.round(end - (last - cell.ms) * scale)).toISOString();
    db.prepare(`UPDATE ${cell.table} SET ${cell.column} = ? WHERE rowid = ?`).run(value, cell.rid);
  }
}
db.exec("COMMIT");
db.close();

console.log(`home   ${home}`);
console.log(`repos  ${reposDir}`);
