import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { FctryError } from "@fctry/core";
import type {
  Board,
  ErrorRecord,
  PluginActionResult,
  PluginDetail,
  PluginSummary,
  PluginValidation,
  Task,
  TaskSummary,
} from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settled } from "../../engine.ts";
import { improveModule } from "../improve/index.ts";
import { tasksModule } from "../tasks/index.ts";
import { CORE_PLUGIN_DIR, fixture, gitIn } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { hostOf, pluginsModule } from "./index.ts";

const GITHUB_DIR = join(dirname(CORE_PLUGIN_DIR), "github");
const TOKEN = "ghp_good";
const REPO = "/repos/acme/demo";

interface Pull {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  draft: boolean;
  user: { login: string };
  head: { ref: string; sha: string };
  base: { ref: string };
  labels: { name: string }[];
  requested_reviewers: { login: string }[];
}

function pull(number: number, fields: Partial<Pull>): Pull {
  return {
    number,
    title: `Pull ${String(number)}`,
    body: null,
    html_url: `https://github.com/acme/demo/pull/${String(number)}`,
    draft: false,
    user: { login: "octocat" },
    head: { ref: `feature/${String(number)}`, sha: `sha${String(number)}` },
    base: { ref: "main" },
    labels: [],
    requested_reviewers: [],
    ...fields,
  };
}

const dependabot = (number: number, title: string, ref: string) =>
  pull(number, {
    title,
    user: { login: "dependabot[bot]" },
    head: { ref, sha: `sha${String(number)}` },
    labels: [{ name: "dependencies" }],
  });

/** api.github.com for `me` with acme/demo (two pulls per page) and its empty fork me/demo. */
class FakeGitHub {
  open: Pull[] = [];
  /** Pull requests that left the open list: number to merged. */
  gone = new Map<number, boolean>();
  /** Check runs by commit sha. */
  checks = new Map<
    string,
    { name: string; status: string; conclusion: string | null; html_url?: string }[]
  >();
  /** Open pull requests with merge conflicts. */
  conflicted = new Set<number>();
  /** Open pull requests whose `mergeable` GitHub has not worked out yet (null). */
  undecided = new Set<number>();
  /** `mergeable_state` by pull request number, where it is not `clean` or `dirty`. */
  mergeStates = new Map<number, string>();
  /** Head shas whose check runs GitHub counts one more of than its pages hold. */
  truncated = new Set<string>();
  /** Commits the base is ahead, by head sha. */
  behind = new Map<string, number>();
  /** False while the token cannot read the repository. */
  readable = true;
  /** True while the list of open pull requests answers with a body that is not JSON. */
  broken = false;
  /** Pull requests whose own page answers 502 for now. */
  failing = new Set<number>();
  /** While set, the list of open pull requests answers only once it resolves. */
  hold: Promise<void> | null = null;
  /** How many times the list of open pull requests was asked for. */
  listed = 0;
  /** Lets the test change the task or disconnect while a single pull is being read. */
  private onPull?: () => Promise<void>;
  pauseNextPull() {
    const started = Promise.withResolvers<undefined>();
    const gate = Promise.withResolvers<undefined>();
    this.onPull = () => {
      delete this.onPull;
      started.resolve(undefined);
      return gate.promise;
    };
    return { started: started.promise, release: gate.resolve };
  }
  /** Every request that was not a GET: method, path and JSON body. */
  writes: [string, string, unknown][] = [];

  fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    const method = init?.method ?? "GET";
    if (method !== "GET" && headers.get("authorization") === `Bearer ${TOKEN}`) {
      this.writes.push([method, url.pathname, JSON.parse(init?.body as string) as unknown]);
      return Promise.resolve(this.write(method, url.pathname));
    }
    if (url.pathname === `${REPO}/pulls`) {
      this.listed += 1;
      if (this.hold !== null) {
        return this.hold.then(() => this.answer(url, headers.get("authorization")));
      }
    }
    if (this.onPull && url.pathname.startsWith(`${REPO}/pulls/`)) {
      return this.onPull().then(() => this.answer(url, headers.get("authorization")));
    }
    return Promise.resolve(this.answer(url, headers.get("authorization")));
  };

  private write(method: string, pathname: string): Response {
    const merge = /^\/repos\/acme\/demo\/pulls\/(\d+)\/merge$/.exec(pathname);
    if (method === "PUT" && merge !== null) {
      const number = Number(merge[1]);
      this.open = this.open.filter((open) => open.number !== number);
      this.gone.set(number, true);
      return Response.json({ merged: true, sha: `merged${String(number)}` });
    }
    if (method === "POST" && /^\/repos\/acme\/demo\/pulls\/\d+\/reviews$/.test(pathname)) {
      return Response.json({ state: "APPROVED" });
    }
    return Response.json({ message: "Not Found" }, { status: 404 });
  }

  private answer(url: URL, authorization: string | null): Response {
    if (url.origin !== "https://api.github.com") throw new Error(`unexpected host ${url.origin}`);
    if (authorization !== `Bearer ${TOKEN}`) {
      return Response.json({ message: "Bad credentials" }, { status: 401 });
    }
    if (url.pathname === "/user") return Response.json({ login: "me" });
    if (!this.readable) return Response.json({ message: "Not Found" }, { status: 404 });
    if (url.pathname === "/repos/me/demo/pulls") return Response.json([]);
    if (url.pathname === `${REPO}/pulls`) {
      if (this.broken) return new Response("<html>busy</html>", { status: 200 });
      const page = Number(url.searchParams.get("page") ?? "1");
      const next = new URL(url);
      next.searchParams.set("page", String(page + 1));
      return Response.json(this.open.slice((page - 1) * 2, page * 2), {
        headers: page * 2 < this.open.length ? { link: `<${next.href}>; rel="next"` } : {},
      });
    }
    const single = /^\/repos\/acme\/demo\/pulls\/(\d+)$/.exec(url.pathname);
    if (single !== null) {
      const number = Number(single[1]);
      if (this.failing.has(number)) {
        return Response.json({ message: "Bad Gateway" }, { status: 502 });
      }
      const open = this.open.find((candidate) => candidate.number === number);
      if (open === undefined) {
        return Response.json({
          ...pull(number, {}),
          state: "closed",
          merged: this.gone.get(number) === true,
        });
      }
      const conflicted = this.conflicted.has(number);
      const undecided = this.undecided.has(number);
      return Response.json({
        ...open,
        state: "open",
        merged: false,
        mergeable: undecided ? null : !conflicted,
        mergeable_state: undecided
          ? "unknown"
          : conflicted
            ? "dirty"
            : open.draft
              ? "draft"
              : (this.mergeStates.get(number) ?? "clean"),
      });
    }
    const compare = /^\/repos\/acme\/demo\/compare\/main\.\.\.(\w+)$/.exec(url.pathname);
    if (compare !== null) {
      return Response.json({ behind_by: this.behind.get(compare[1] ?? "") ?? 0 });
    }
    const commit = /^\/repos\/acme\/demo\/commits\/(\w+)\/(check-runs|status)$/.exec(url.pathname);
    if (commit !== null) {
      if (commit[2] === "status") {
        return Response.json({ state: "pending", total_count: 0, statuses: [] });
      }
      // Two check runs per page, like the open pull requests.
      const sha = commit[1] ?? "";
      const runs = this.checks.get(sha) ?? [];
      const page = Number(url.searchParams.get("page") ?? "1");
      const next = new URL(url);
      next.searchParams.set("page", String(page + 1));
      return Response.json(
        {
          total_count: runs.length + (this.truncated.has(sha) ? 1 : 0),
          check_runs: runs.slice((page - 1) * 2, page * 2),
        },
        { headers: page * 2 < runs.length ? { link: `<${next.href}>; rel="next"` } : {} },
      );
    }
    return Response.json({ message: "Not Found" }, { status: 404 });
  }
}

interface Synced {
  projects: {
    project: string;
    created: { kind: string; number: number }[];
    error: string | null;
  }[];
  error: string | null;
}

let f: Fixture;
let github: FakeGitHub;

const tasks = () => f.call<TaskSummary[]>("task.list", { project: "demo" });
/** The `github.synced` events so far, oldest first. */
const syncedEvents = () =>
  f.engine.store.events
    .since(0, 1_000)
    .flatMap((event) =>
      event.type === "plugin.event" && event.data.name === "github.synced" ? [event] : [],
    );
const sync = () => f.call<Synced>("github.sync", {}, "agent");
/** The full task (with the ticket body) of a pull request; `task.list` has summaries only. */
async function taskOf(number: number): Promise<Task> {
  const found = (await tasks()).find((task) => task.ticket?.externalId === String(number));
  if (found === undefined) throw new Error(`no task for pull request ${String(number)}`);
  const task = f.engine.store.tasks.get(found.id);
  if (task === null) throw new Error(`no task ${found.id}`);
  return task;
}

beforeEach(async () => {
  f = await fixture([tasksModule, improveModule, pluginsModule]);
  github = new FakeGitHub();
  vi.stubGlobal("fetch", github.fetch);
  gitIn(f.repo, "remote", "add", "origin", "git@github.com:acme/demo.git");
  await f.call("project.add", { path: f.repo });
});

afterEach(async () => {
  vi.useRealTimers();
  await f.cleanup();
  vi.unstubAllGlobals();
});

async function greenUpdate() {
  await f.call("plugin.approve", { id: "github" }, "ui");
  await f.call("github.connect", { token: TOKEN }, "ui");
  const pull = dependabot(4, "Bump zod from 4.0.5 to 4.1.0", "dependabot/npm_and_yarn/zod");
  github.open = [pull];
  github.checks.set("sha4", [{ name: "test", status: "completed", conclusion: "success" }]);
  await sync();
  const task = await taskOf(4);
  expect(task.pr).toMatchObject({ state: "open", mergeable: true, ci: "passing" });
  return { id: task.id, pull };
}

describe("the github plugin", () => {
  it("ships beside the core plugin, valid and waiting for a human's approval", async () => {
    const listed = await f.call<PluginSummary[]>("plugin.list", {});
    expect(listed.find((plugin) => plugin.id === "github")).toMatchObject({
      scope: "global",
      path: GITHUB_DIR,
      state: "needs_approval",
      enabled: false,
    });
    expect(await f.call<PluginValidation>("plugin.validate", { path: GITHUB_DIR })).toEqual({
      ok: true,
      problems: [],
    });
  });

  it("keeps the token to humans and never returns it", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    const asAgent = f.engine.invoke("github.connect", { token: TOKEN }, "agent");
    await expect(asAgent).rejects.toMatchObject({ code: "forbidden_actor" });
    await expect(asAgent).rejects.toBeInstanceOf(FctryError);

    expect(await f.call("github.connect", { token: "ghp_bad" }, "ui")).toMatchObject({
      connected: false,
      login: null,
      error: "GitHub rejected the token (401). Save a valid token.",
    });
    const connected = await f.call("github.connect", { token: ` ${TOKEN}\n` }, "ui");
    expect(connected).toMatchObject({
      connected: true,
      login: "me",
      projects: [{ id: "demo", repo: "acme/demo" }],
      error: null,
    });
    expect(JSON.stringify(connected)).not.toContain(TOKEN);
    expect(JSON.stringify(await f.call("github.status", {}, "agent"))).not.toContain(TOKEN);

    expect(await f.call("github.disconnect", {}, "ui")).toMatchObject({ connected: false });
    expect((await sync()).error).toBe(
      "No token is saved. Add a personal access token in Settings, Plugins, GitHub connector.",
    );
  });

  it("brings each wanted pull request in once and follows its CI and merge state", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    github.open = [
      pull(1, {
        title: "Add retries",
        body: "Retries on timeout.",
        head: { ref: "feature/retries", sha: "sha1" },
        requested_reviewers: [{ login: "me" }],
      }),
      pull(2, { draft: true, requested_reviewers: [{ login: "me" }] }),
      pull(3, { requested_reviewers: [{ login: "someone-else" }] }),
      dependabot(
        4,
        "build(deps): bump @types/node from 24.0.0 to 24.1.0 in /apps/web",
        "dependabot/npm_and_yarn/apps/web/types/node-24.1.0",
      ),
      dependabot(5, "Bump the dev group with 3 updates", "dependabot/github_actions/dev-1a2b3c"),
    ];
    github.checks.set("sha4", [
      { name: "lint", status: "completed", conclusion: "success" },
      {
        name: "test",
        status: "completed",
        conclusion: "failure",
        html_url: "https://github.com/acme/demo/runs/2",
      },
    ]);

    const first = await sync();
    expect(first.error).toBeNull();
    expect(first.projects).toMatchObject([{ project: "demo", error: null }]);
    expect(first.projects[0]?.created.map(({ kind, number }) => [kind, number])).toEqual([
      ["review", 1],
      ["maintain", 4],
      ["maintain", 5],
    ]);

    expect(await taskOf(1)).toMatchObject({
      process_id: "core/review",
      title: "Add retries",
      ticket: {
        source: "github:acme/demo#1",
        url: "https://github.com/acme/demo/pull/1",
        body: "Retries on timeout.",
      },
      input: {
        pr: { number: 1, author: "octocat", headRef: "feature/retries", baseRef: "main" },
      },
      pr: null,
    });
    expect(await taskOf(4)).toMatchObject({
      process_id: "core/maintain",
      ticket: { labels: ["dependencies"] },
      input: {
        pr: { number: 4, author: "dependabot[bot]" },
        update: {
          ecosystem: "npm",
          package: "@types/node",
          from: "24.0.0",
          to: "24.1.0",
          semver: "minor",
        },
      },
      pr: {
        number: 4,
        state: "open",
        ci: "failing",
        checks: [
          { name: "lint", state: "passing" },
          { name: "test", state: "failing", url: "https://github.com/acme/demo/runs/2" },
        ],
        conflicts: false,
        behind: 0,
      },
    });
    expect(await taskOf(5)).toMatchObject({
      input: {
        update: {
          ecosystem: "github_actions",
          package: "dev group",
          from: "",
          to: "",
          semver: "unknown",
        },
      },
      pr: { state: "open", ci: "unknown", checks: [] },
    });

    // A second sync creates nothing, and a cancelled task stays cancelled.
    await f.call("task.cancel", { id: (await taskOf(1)).id }, "ui");
    expect((await sync()).projects[0]?.created).toEqual([]);
    expect(await tasks()).toHaveLength(3);

    // CI turns green, then the pull request is merged on GitHub.
    github.checks.set("sha4", [{ name: "test", status: "completed", conclusion: "success" }]);
    await sync();
    expect((await taskOf(4)).pr).toMatchObject({ state: "open", ci: "passing" });
    github.open = github.open.filter((open) => open.number !== 4);
    github.gone.set(4, true);
    await sync();
    expect(await taskOf(4)).toMatchObject({
      stage: "merged",
      status: "done",
      pr: { state: "merged", ci: "passing" },
    });
  });

  it("shows CI steps, conflicts and staleness on the card and merges only when switched on and clean", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    github.open = [dependabot(4, "Bump zod from 4.0.5 to 4.1.0", "dependabot/npm_and_yarn/zod")];
    github.checks.set("sha4", [
      { name: "lint", status: "completed", conclusion: "success" },
      { name: "test", status: "in_progress", conclusion: null },
      { name: "docs", status: "completed", conclusion: "skipped" },
    ]);
    github.conflicted.add(4);
    github.behind.set("sha4", 3);
    await sync();
    const { id } = await taskOf(4);
    const card = async () => {
      const board = await f.call<Board>("board.get", { area: "maintain", project: "demo" });
      const found = board.columns.flatMap((column) => column.cards).find((c) => c.id === id);
      if (found === undefined) throw new Error(`no card ${id}`);
      return found;
    };
    const merge = () =>
      f.call<PluginActionResult>(
        "plugin.action",
        { plugin: "github", action: "approve-merge", task: id },
        "ui",
      );

    expect(await card()).toMatchObject({
      pr: {
        ci: "pending",
        checks: [
          { name: "lint", state: "passing" },
          { name: "test", state: "pending" },
        ],
        conflicts: true,
        behind: 3,
      },
      // Writing is off until a human switches it on.
      actions: [{ plugin: "github", id: "refresh" }],
    });
    await expect(merge()).rejects.toMatchObject({ code: "conflict" });
    await expect(
      f.engine.invoke("plugin.configure", { id: "github", values: { merge: true } }, "agent"),
    ).rejects.toMatchObject({ code: "forbidden_actor" });

    await f.call(
      "plugin.configure",
      { id: "github", values: { merge: true, mergeMethod: "rebase" } },
      "ui",
    );
    expect((await card()).actions).toEqual([
      {
        plugin: "github",
        id: "refresh",
        title: "Sync with GitHub",
        via: "command",
        confirm: false,
      },
      {
        plugin: "github",
        id: "approve-merge",
        title: "Approve and merge via API",
        via: "command",
        confirm: true,
      },
    ]);
    expect(await merge()).toMatchObject({
      exitCode: 1,
      message: "#4 has merge conflicts with main. Rebase it first.",
    });
    github.conflicted.clear();
    expect(await merge()).toMatchObject({
      exitCode: 1,
      message: "CI of #4 is still running: test. Merge when it has finished.",
    });
    github.checks.set("sha4", [{ name: "test", status: "completed", conclusion: "failure" }]);
    expect(await merge()).toMatchObject({ exitCode: 1, message: "CI of #4 is failing: test." });
    expect(github.writes).toEqual([]);

    github.checks.set("sha4", [{ name: "test", status: "completed", conclusion: "success" }]);
    expect(await merge()).toMatchObject({
      exitCode: 0,
      message: null,
      lines: ["Approved #4 and merged it (rebase) as merged4."],
    });
    expect(github.writes).toEqual([
      ["POST", `${REPO}/pulls/4/reviews`, { event: "APPROVE", commit_id: "sha4" }],
      ["PUT", `${REPO}/pulls/4/merge`, { merge_method: "rebase", sha: "sha4" }],
    ]);
    expect(await taskOf(4)).toMatchObject({
      stage: "merged",
      status: "done",
      pr: { state: "merged" },
    });

    await f.call("plugin.configure", { id: "github", values: { merge: false } }, "ui");
    await expect(f.engine.invoke("github.merge", { id }, "ui")).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("marks only an open, clean, fully read pull request mergeable on its card, and takes it back when it cannot be read", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    const bump = (number: number, name: string, ecosystem = "npm_and_yarn") =>
      dependabot(
        number,
        `Bump ${name} from 1.0.0 to 1.1.0`,
        `dependabot/${ecosystem}/${name}-1.1.0`,
      );
    github.open = [
      bump(4, "zod"),
      { ...bump(5, "zod"), draft: true },
      bump(6, "vitest"),
      bump(7, "actions/checkout", "github_actions"),
      bump(8, "eslint"),
      bump(10, "prettier"),
      bump(11, "vite"),
      bump(12, "react"),
      bump(13, "tsx"),
    ];
    for (const number of [4, 5, 6, 7, 8, 10, 11, 12]) {
      github.checks.set(`sha${String(number)}`, [
        { name: "lint", status: "completed", conclusion: "success" },
        { name: "test", status: "completed", conclusion: "neutral" },
        { name: "docs", status: "completed", conclusion: "skipped" },
      ]);
    }
    github.undecided.add(6);
    github.conflicted.add(8);
    github.behind.set("sha10", 2);
    github.mergeStates.set(10, "behind");
    github.mergeStates.set(11, "blocked");
    // GitHub counts a check run of #12 that its pages do not hold.
    github.truncated.add("sha12");
    // Neutral and skipped checks by themselves must not turn CI green.
    github.checks.set("sha5", [
      { name: "lint", status: "completed", conclusion: "neutral" },
      { name: "docs", status: "completed", conclusion: "skipped" },
    ]);
    // A conclusion fctry does not know is no pass.
    github.checks.set("sha13", [{ name: "test", status: "completed", conclusion: "stale" }]);
    await sync();

    const card = async (number: number) => {
      const { id } = await taskOf(number);
      const board = await f.call<Board>("board.get", { area: "maintain", project: "demo" });
      const found = board.columns.flatMap((column) => column.cards).find((c) => c.id === id);
      if (found === undefined) throw new Error(`no card for #${String(number)}`);
      return found;
    };
    const mergeable = async () => {
      const marked = [];
      for (const number of [4, 5, 6, 7, 8, 10, 11, 12, 13]) {
        if ((await card(number)).pr?.mergeable === true) marked.push(number);
      }
      return marked;
    };
    const reports = () =>
      f.engine.store.events.since(0, 10_000).filter((event) => event.type === "pr.updated").length;

    expect(await card(4)).toMatchObject({
      pr: {
        state: "open",
        ci: "passing",
        checks: [{ name: "lint", state: "passing" }],
        conflicts: false,
        behind: 0,
        mergeable: true,
      },
      update: { ecosystem: "npm", package: "zod", from: "1.0.0", to: "1.1.0", semver: "minor" },
    });
    expect(await card(7)).toMatchObject({
      pr: { ci: "passing", conflicts: false, behind: 0, mergeable: true },
      update: { ecosystem: "github_actions", package: "actions/checkout" },
    });
    // Draft, undecided, conflicting, behind under branch protection, blocked, partly read.
    expect(await mergeable()).toEqual([4, 7, 13]);
    expect((await card(5)).pr).toMatchObject({
      ci: "unknown",
      checks: [],
      conflicts: false,
      behind: 0,
    });
    // Undecided is not reported as free of conflicts, though the card's default reads false.
    expect((await taskOf(6)).pr).not.toHaveProperty("conflicts");
    expect((await card(8)).pr).toMatchObject({ conflicts: true });
    expect((await card(10)).pr).toMatchObject({ ci: "passing", conflicts: false, behind: 2 });
    expect((await card(11)).pr).toMatchObject({ ci: "passing", conflicts: false, behind: 0 });
    expect((await card(12)).pr).toMatchObject({ ci: "unknown", conflicts: false, behind: 0 });
    // Mergeable on GitHub, but CI is not passing: `ci` says so on its own.
    expect((await card(13)).pr).toMatchObject({
      ci: "unknown",
      checks: [{ name: "test", state: "unknown" }],
    });

    // Nothing changed on GitHub: nothing is reported again.
    const reported = reports();
    await sync();
    expect(reports()).toBe(reported);

    // GitHub works out #6.
    github.undecided.delete(6);
    await sync();
    expect((await card(6)).pr).toMatchObject({ conflicts: false, mergeable: true });

    // #4 cannot be read for now: its claim goes once, its other facts stay.
    github.failing.add(4);
    expect((await sync()).projects[0]?.error).toContain("/pulls/4: Bad Gateway");
    expect((await card(4)).pr).toMatchObject({
      ci: "passing",
      conflicts: false,
      behind: 0,
      mergeable: false,
    });
    const afterFailure = reports();
    await sync();
    expect(reports()).toBe(afterFailure);
    github.failing.clear();
    await sync();
    expect((await card(4)).pr?.mergeable).toBe(true);

    // The repository cannot be read: no pull request of the project keeps its claim.
    github.readable = false;
    expect((await sync()).projects[0]?.error).toContain("404");
    expect(await mergeable()).toEqual([]);
    github.readable = true;
    await sync();
    expect(await mergeable()).toEqual([4, 6, 7, 13]);

    // Without a token nothing keeps them current.
    await f.call("github.disconnect", {}, "ui");
    expect(await mergeable()).toEqual([]);
    expect(github.writes).toEqual([]);
  });

  it("withdraws a green report even when an HTTP 200 response cannot be decoded", async () => {
    const { id } = await greenUpdate();
    github.broken = true;
    expect((await sync()).error).toMatch(/JSON/);
    expect(f.engine.store.tasks.get(id)?.pr).toMatchObject({ state: "open", mergeable: false });
    github.broken = false;
    await sync();
    expect(f.engine.store.tasks.get(id)?.pr?.mergeable).toBe(true);
  });

  it("does not reopen a PR when a slow refresh fails after it closed", async () => {
    const { id, pull } = await greenUpdate();
    const { started, release } = github.pauseNextPull();
    const pending = f.engine.invoke("github.refresh", { id }, "agent");
    await started;
    try {
      await f.engine.invoke(
        "pr.set",
        { id, number: 4, url: pull.html_url, state: "closed" },
        "agent",
      );
      github.failing.add(4);
    } finally {
      release(undefined);
    }
    await expect(pending).resolves.toMatchObject({ ok: false });
    expect(f.engine.store.tasks.get(id)?.pr?.state).toBe("closed");
  });

  it("keeps a late answer from the previous connection off the board, even with the same token", async () => {
    const { id } = await greenUpdate();
    github.conflicted.add(4);
    await sync();
    github.conflicted.clear();
    const { started, release } = github.pauseNextPull();
    const pending = f.engine.invoke("github.refresh", { id }, "agent");
    await started;
    try {
      await f.engine.invoke("github.disconnect", {}, "ui");
      await f.engine.invoke("github.connect", { token: TOKEN }, "ui");
    } finally {
      release(undefined);
    }
    await expect(pending).resolves.toMatchObject({ ok: false });
    expect(f.engine.store.tasks.get(id)?.pr?.mergeable).toBe(false);
    await sync();
    expect(f.engine.store.tasks.get(id)?.pr?.mergeable).toBe(true);
  });

  it("requires a fresh report after reopening an update cancelled before disconnect", async () => {
    const { id } = await greenUpdate();
    await f.call("task.cancel", { id }, "ui");
    await f.call("github.disconnect", {}, "ui");
    await f.call("task.reopen", { id }, "ui");
    expect(f.engine.store.tasks.get(id)).toMatchObject({
      status: "active",
      pr: { number: 4, mergeable: false },
    });
  });

  it("refreshes manually imported updates from their PR URL, also without a GitHub origin", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    const renovation = pull(8, { user: { login: "renovate[bot]" } });
    github.open = [renovation];
    github.checks.set("sha8", [{ name: "test", status: "completed", conclusion: "success" }]);
    const { id } = await f.call<Task>("task.create", {
      project: "demo",
      kind: "maintain",
      title: "Update zod to 4.1.0",
      input: {
        pr: {
          number: 8,
          url: renovation.html_url,
          headRef: "renovate/zod-4",
          author: "renovate[bot]",
        },
        update: { ecosystem: "npm", package: "zod", from: "4.0.5", to: "4.1.0", semver: "minor" },
      },
    });
    await sync();
    expect(f.engine.store.tasks.get(id)?.pr).toMatchObject({ ci: "passing", mergeable: true });
    github.behind.set("sha8", 3);
    await sync();
    expect(f.engine.store.tasks.get(id)?.pr?.behind).toBe(3);
    gitIn(f.repo, "remote", "remove", "origin");
    github.checks.set("sha8", [{ name: "test", status: "completed", conclusion: "failure" }]);
    await sync();
    expect(f.engine.store.tasks.get(id)?.pr?.ci).toBe("failing");
    github.open = [];
    await sync();
    expect(f.engine.store.tasks.get(id)?.pr?.state).toBe("closed");
  });

  it("takes a rejected merge out of the green set and never approves unread checks", async () => {
    const { id, pull } = await greenUpdate();
    await f.call("plugin.configure", { id: "github", values: { merge: true } }, "ui");
    const refuse = async () => {
      expect(await f.call("github.merge", { id }, "ui")).toMatchObject({ ok: false });
      expect(github.writes).toEqual([]);
    };
    const reset = async () => {
      await sync();
      expect(f.engine.store.tasks.get(id)?.pr).toMatchObject({ ci: "passing", mergeable: true });
    };
    github.truncated.add("sha4");
    await refuse();
    expect(f.engine.store.tasks.get(id)?.pr?.mergeable).toBe(false);
    github.truncated.clear();
    await reset();
    pull.draft = true;
    await refuse();
    expect(f.engine.store.tasks.get(id)?.pr?.mergeable).toBe(false);
    pull.draft = false;
    await reset();
    github.conflicted.add(4);
    await refuse();
    expect(f.engine.store.tasks.get(id)?.pr?.mergeable).toBe(false);
    github.conflicted.clear();
    await reset();
    github.failing.add(4);
    await refuse();
    expect(f.engine.store.tasks.get(id)?.pr?.mergeable).toBe(false);
    github.failing.clear();
    await reset();
    github.checks.set("sha4", [{ name: "test", status: "completed", conclusion: "failure" }]);
    await refuse();
    expect(f.engine.store.tasks.get(id)?.pr?.ci).toBe("failing");
    github.checks.set("sha4", [{ name: "test", status: "completed", conclusion: "success" }]);
    await reset();
    github.open = [];
    await refuse();
    expect(f.engine.store.tasks.get(id)?.pr?.state).toBe("closed");
  });

  it("distinguishes no configured checks from an incomplete result for an explicit human merge", async () => {
    const { id } = await greenUpdate();
    await f.call("plugin.configure", { id: "github", values: { merge: true } }, "ui");
    github.checks.clear();
    github.truncated.add("sha4");
    expect(await f.call("github.merge", { id }, "ui")).toMatchObject({ ok: false });
    expect(github.writes).toEqual([]);
    github.truncated.clear();
    expect(await f.call("github.merge", { id }, "ui")).toMatchObject({ ok: true });
    expect(f.engine.store.tasks.get(id)).toMatchObject({ status: "done", pr: { state: "merged" } });
  });

  it("reads a task's pull request on request and when its page opens, and syncs from the board", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    github.open = [dependabot(4, "Bump zod from 4.0.5 to 4.1.0", "dependabot/npm_and_yarn/zod")];
    github.checks.set("sha4", [{ name: "test", status: "in_progress", conclusion: null }]);
    await sync();
    const { id } = await taskOf(4);
    expect((await taskOf(4)).pr).toMatchObject({ ci: "pending" });

    // The card's button reads it at once.
    github.checks.set("sha4", [{ name: "test", status: "completed", conclusion: "failure" }]);
    github.behind.set("sha4", 2);
    expect(
      await f.call<PluginActionResult>(
        "plugin.action",
        { plugin: "github", action: "refresh", task: id },
        "ui",
      ),
    ).toMatchObject({ exitCode: 0, lines: ["#4 is open: checks failing, 2 commits behind main."] });
    expect((await taskOf(4)).pr).toMatchObject({ ci: "failing", behind: 2 });

    // Opening its page does too, once a minute.
    github.checks.set("sha4", [{ name: "test", status: "completed", conclusion: "success" }]);
    const opened = async () => {
      const answer = await f.call<{ delivered: number }>(
        "signal.send",
        { name: "task.opened", task: id },
        "ui",
      );
      await settled(f.engine);
      await hostOf(f.engine).settled();
      return answer.delivered;
    };
    expect(await opened()).toBe(1);
    expect((await taskOf(4)).pr).toMatchObject({ ci: "passing" });
    expect(await opened()).toBe(0);

    // A Build task whose agent reported its pull request is followed by the sync until merged.
    const build = await f.call<Task>("task.create", { project: "demo", kind: "build", title: "B" });
    f.moveTo(build.id, "pr");
    await f.call(
      "pr.set",
      { id: build.id, number: 9, url: "https://github.com/acme/demo/pull/9", state: "open" },
      "agent",
    );
    github.open.push(pull(9, {}));
    github.checks.set("sha9", [{ name: "test", status: "completed", conclusion: "success" }]);

    // The board offers the sync; it syncs the board's project.
    const board = await f.call<Board>("board.get", { area: "build", project: "demo" });
    expect(board.actions).toEqual([
      {
        plugin: "github",
        id: "sync-build",
        title: "Sync with GitHub",
        via: "command",
        confirm: false,
      },
    ]);
    expect(
      await f.call<PluginActionResult>(
        "plugin.action",
        { plugin: "github", action: "sync-build", project: "demo" },
        "ui",
      ),
    ).toMatchObject({ exitCode: 0, message: null, lines: ["acme/demo: 0 new tasks."] });
    expect(f.engine.store.tasks.get(build.id)?.pr).toMatchObject({ state: "open", ci: "passing" });

    github.open = github.open.filter((open) => open.number !== 9);
    github.gone.set(9, true);
    await sync();
    expect(f.engine.store.tasks.get(build.id)).toMatchObject({
      stage: "merged",
      pr: { state: "merged" },
    });

    // A sync that created, changed or failed something tells the other plugins; one that did
    // nothing stays quiet.
    const synced = () =>
      f.engine.store.events
        .since(0, 1_000)
        .flatMap((event) =>
          event.type === "plugin.event" && event.data.name === "github.synced" ? [event] : [],
        );
    expect(synced().at(-2)).toMatchObject({
      projectId: "demo",
      data: {
        data: {
          projects: [{ project: "demo", repo: "acme/demo", created: 0, updated: 1, error: null }],
        },
      },
    });
    expect(synced().at(-1)).toMatchObject({ projectId: null, actor: "plugin:github" });
    const count = synced().length;
    await sync();
    expect(synced()).toHaveLength(count);
  });

  it("reads a fork's pull request in its upstream, and one failing pull request spares the others", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    github.open = [dependabot(4, "Bump zod from 4.0.5 to 4.1.0", "dependabot/npm_and_yarn/zod")];
    await sync();
    // The fork acme/demo has a merged #9 of its own; the task's #9 is in upstream/demo.
    github.gone.set(9, true);
    const build = await f.call<Task>("task.create", { project: "demo", kind: "build", title: "B" });
    f.moveTo(build.id, "pr");
    await f.call(
      "pr.set",
      { id: build.id, number: 9, url: "https://github.com/upstream/demo/pull/9", state: "open" },
      "agent",
    );
    github.checks.set("sha4", [{ name: "test", status: "completed", conclusion: "failure" }]);

    const outcome = await sync();
    expect(outcome.projects).toMatchObject([
      {
        project: "demo",
        error: `${build.id}: GitHub answered 404 for /repos/upstream/demo/pulls/9: Not Found`,
      },
    ]);
    expect(f.engine.store.tasks.get(build.id)).toMatchObject({
      stage: "pr",
      pr: { state: "open" },
    });
    expect((await taskOf(4)).pr).toMatchObject({ ci: "failing" });
    expect(await f.call("github.refresh", { id: build.id }, "agent")).toEqual({
      ok: false,
      message: "GitHub answered 404 for /repos/upstream/demo/pulls/9: Not Found",
    });

    // The same failure again is not told to the other plugins again.
    const told = syncedEvents().length;
    await sync();
    expect(syncedEvents()).toHaveLength(told);

    // A link fctry cannot read names no repository: the origin's #9 is not taken for it.
    await f.call(
      "pr.set",
      { id: build.id, number: 9, url: "http://github.com/upstream/demo/pull/9", state: "open" },
      "agent",
    );
    expect(await f.call("github.refresh", { id: build.id }, "agent")).toEqual({
      ok: false,
      message: `${build.id} has no pull request in a github.com repository.`,
    });
    expect(f.engine.store.tasks.get(build.id)).toMatchObject({
      stage: "pr",
      pr: { state: "open", url: "http://github.com/upstream/demo/pull/9" },
    });
  });

  it("keeps syncing, refreshing and merging a Maintain pull in its upstream after switching to a fork", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    await f.call("plugin.configure", { id: "github", values: { merge: true } }, "ui");
    github.open = [dependabot(4, "Bump zod from 4.0.5 to 4.1.0", "dependabot/npm_and_yarn/zod")];
    // The first lookup fails: only the input identifies the pull request.
    github.failing.add(4);
    await sync();
    const { id, pr } = await taskOf(4);
    expect(pr).toBeNull();
    github.failing.clear();
    gitIn(f.repo, "remote", "set-url", "origin", "git@github.com:me/demo.git");

    github.checks.set("sha4", [{ name: "test", status: "in_progress", conclusion: null }]);
    expect((await sync()).projects[0]?.error).toBeNull();
    expect((await taskOf(4)).pr).toMatchObject({ state: "open", ci: "pending" });
    // Absence from the fork's open list must not end tracking.
    github.checks.set("sha4", [{ name: "test", status: "completed", conclusion: "failure" }]);
    await sync();
    expect((await taskOf(4)).pr).toMatchObject({ ci: "failing" });
    expect(await f.call("github.merge", { id }, "ui")).toMatchObject({
      ok: false,
      message: "CI of #4 is failing: test.",
    });
    github.checks.set("sha4", [{ name: "test", status: "completed", conclusion: "success" }]);
    expect(await f.call("github.refresh", { id }, "agent")).toMatchObject({ ok: true });
    expect((await taskOf(4)).pr).toMatchObject({ ci: "passing" });
    expect(await f.call("github.merge", { id }, "ui")).toMatchObject({ ok: true });
    expect(github.writes).toEqual([
      ["POST", `${REPO}/pulls/4/reviews`, { event: "APPROVE", commit_id: "sha4" }],
      ["PUT", `${REPO}/pulls/4/merge`, { merge_method: "squash", sha: "sha4" }],
    ]);
  });

  it("refuses conflicting or malformed pull URLs instead of acting on origin's same-numbered pull", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    await f.call("plugin.configure", { id: "github", values: { merge: true } }, "ui");
    github.open = [dependabot(4, "Bump zod from 4.0.5 to 4.1.0", "dependabot/npm_and_yarn/zod")];
    await sync();
    const { id } = await taskOf(4);
    github.checks.set("sha4", [{ name: "test", status: "completed", conclusion: "success" }]);

    for (const url of [
      "https://github.com/acme/demo/pull/5",
      "https://other.example/acme/demo/pull/4",
      "https://github.com/acme/demo?bad/pull/4",
    ]) {
      await f.call("pr.set", { id, number: 4, url, state: "open" }, "agent");
      expect(await f.call("github.refresh", { id }, "agent")).toMatchObject({ ok: false });
      expect(await f.call("github.merge", { id }, "ui")).toMatchObject({ ok: false });
      expect((await sync()).projects[0]?.error).toContain(id);
      expect((await taskOf(4)).pr).toMatchObject({ url, ci: "unknown", state: "open" });
    }
    expect(github.writes).toEqual([]);
  });

  it("falls back to origin when a task input names a pull number without a URL", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    github.open = [pull(9, {})];
    const { id } = await f.call<Task>("task.create", {
      project: "demo",
      kind: "build",
      title: "B",
      input: { pr: { number: 9 } },
    });
    expect(await f.call("github.refresh", { id }, "agent")).toMatchObject({ ok: true });
    expect(f.engine.store.tasks.get(id)?.pr).toMatchObject({
      number: 9,
      url: "https://github.com/acme/demo/pull/9",
      state: "open",
    });
  });

  it("keeps following a closed pull request until GitHub answers for it", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    github.open = [
      pull(1, { requested_reviewers: [{ login: "me" }] }),
      dependabot(4, "Bump zod from 4.0.5 to 4.1.0", "dependabot/npm_and_yarn/zod"),
    ];
    await sync();
    const review = await taskOf(1);
    const maintain = await taskOf(4);
    // Both are merged, but GitHub fails to answer for them; an open Build pull request still is.
    const build = await f.call<Task>("task.create", { project: "demo", kind: "build", title: "B" });
    f.moveTo(build.id, "pr");
    await f.call(
      "pr.set",
      { id: build.id, number: 9, url: "https://github.com/acme/demo/pull/9", state: "open" },
      "agent",
    );
    github.open = [pull(9, {})];
    github.checks.set("sha9", [{ name: "test", status: "completed", conclusion: "success" }]);
    github.gone.set(1, true);
    github.gone.set(4, true);
    github.failing = new Set([1, 4]);

    const failed = await sync();
    expect(failed.projects[0]?.error).toBe(
      `${review.id}: GitHub answered 502 for /repos/acme/demo/pulls/1: Bad Gateway; ${maintain.id}: GitHub answered 502 for /repos/acme/demo/pulls/4: Bad Gateway`,
    );
    expect(f.engine.store.tasks.get(build.id)?.pr).toMatchObject({ ci: "passing" });
    const merged = (id: string) =>
      f.engine.store.events
        .listByTask(id)
        .filter(
          (event) =>
            event.type === "task.note" &&
            event.data.text === "The pull request was merged on GitHub.",
        );
    expect(merged(review.id)).toHaveLength(0);
    expect((await taskOf(4)).pr).toMatchObject({ state: "open" });

    github.failing.clear();
    expect((await sync()).projects[0]?.error).toBeNull();
    expect(merged(review.id)).toHaveLength(1);
    expect(await taskOf(4)).toMatchObject({ stage: "merged", pr: { state: "merged" } });
    await sync();
    expect(merged(review.id)).toHaveLength(1);
  });

  it("runs the sync of one project only after the job, so both never race on a pull request", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    github.open = [pull(1, { requested_reviewers: [{ login: "me" }] })];
    await sync();
    const { id } = await taskOf(1);
    github.open = [];
    github.gone.set(1, true);

    // The job's request for the open pull requests waits; the project's sync must not ask yet.
    const { promise: held, resolve: release } = Promise.withResolvers<undefined>();
    github.hold = held;
    github.listed = 0;
    const all = sync();
    await vi.waitFor(() => {
      expect(github.listed).toBe(1);
    });
    const one = f.call<Synced>("github.sync", { project: "demo" }, "agent");
    // Nothing tells when the project's sync reached its wait: it would reach GitHub within a
    // few milliseconds (a git call first), so 300 ms without a second request show it waits.
    await expect(
      vi.waitFor(
        () => {
          expect(github.listed).toBe(2);
        },
        { timeout: 300 },
      ),
    ).rejects.toThrow();
    github.hold = null;
    release(undefined);

    expect((await all).error).toBeNull();
    expect(await one).toMatchObject({ ok: true, error: null, projects: [{ error: null }] });
    expect(github.listed).toBe(2);
    const notes = f.engine.store.events
      .listByTask(id)
      .filter(
        (event) =>
          event.type === "task.note" &&
          event.data.text === "The pull request was merged on GitHub.",
      );
    expect(notes).toHaveLength(1);
  });

  it("answers the board action with this sync's failure, not the last good sync", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    const run = () =>
      f.call<PluginActionResult>(
        "plugin.action",
        { plugin: "github", action: "sync-review" },
        "ui",
      );
    expect(await run()).toMatchObject({ exitCode: 0, lines: ["acme/demo: 0 new tasks."] });
    github.broken = true;
    const told = syncedEvents().length;
    const failed = await run();
    expect(failed.exitCode).toBe(1);
    expect(failed.message).toMatch(/JSON/);
    // The other plugins hear of the failure once, not on every sync it lasts.
    expect(syncedEvents()).toHaveLength(told + 1);
    expect(syncedEvents().at(-1)?.data.data).toMatchObject({ error: failed.message });
    await run();
    expect(syncedEvents()).toHaveLength(told + 1);
  });

  it("leaves the boards alone while the automatic sync is off", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    await f.call("plugin.configure", { id: "github", values: { intervalMinutes: 0 } }, "ui");
    github.open = [pull(1, { requested_reviewers: [{ login: "me" }] })];
    expect(
      (
        await f.call<{ delivered: number }>(
          "signal.send",
          { name: "board.opened", area: "review", process: "core/review" },
          "ui",
        )
      ).delivered,
    ).toBe(1);
    await settled(f.engine);
    await hostOf(f.engine).settled();
    const job = (await f.call<PluginDetail>("plugin.get", { id: "github" })).jobs.find(
      (one) => one.id === "sync",
    );
    expect(job).toMatchObject({ running: false, lastRunAt: null });
    expect(await tasks()).toEqual([]);
  });

  it("syncs when a board opens after a while without a sync", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    github.open = [pull(1, { requested_reviewers: [{ login: "me" }] })];
    const open = async () => {
      await f.call(
        "signal.send",
        { name: "board.opened", area: "review", process: "core/review" },
        "ui",
      );
      await settled(f.engine);
      await hostOf(f.engine).settled();
    };
    await open();
    await vi.waitFor(async () => {
      expect(await tasks()).toHaveLength(1);
    });
    // A sync just ran: opening the board again within 5 minutes does not start the job.
    const job = async () =>
      (await f.call<PluginDetail>("plugin.get", { id: "github" })).jobs.find(
        (one) => one.id === "sync",
      );
    await vi.waitFor(async () => {
      expect((await job())?.running).toBe(false);
    });
    const before = await job();
    hostOf(f.engine).signalThrottleMs = 0;
    await open();
    expect(await job()).toMatchObject({ running: false, lastRunAt: before?.lastRunAt });
  });

  it("reports a repository the token cannot read once, not on every sync", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    github.readable = false;
    const failed = await sync();
    expect(failed.projects).toMatchObject([
      { project: "demo", error: "GitHub answered 404 for /repos/acme/demo/pulls: Not Found" },
    ]);
    await sync();
    const errors = await f.call<ErrorRecord[]>("error.list", {});
    expect(errors.filter((row) => row.source === "plugin:github")).toMatchObject([
      {
        message:
          "GitHub sync failed: demo: GitHub answered 404 for /repos/acme/demo/pulls: Not Found",
      },
    ]);
  });

  it("syncs by itself once a token is saved", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await f.call("plugin.approve", { id: "github" }, "ui");
    await f.call("github.connect", { token: TOKEN }, "ui");
    github.open = [pull(1, { requested_reviewers: [{ login: "me" }] })];
    expect(await tasks()).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    vi.useRealTimers();
    await vi.waitFor(async () => {
      expect(await tasks()).toHaveLength(1);
    });
  });

  it("moves a token and settings kept in plugin_kv before 0.2 into its secret and settings", async () => {
    f.engine.store.pluginKv.set("github", "token", TOKEN);
    f.engine.store.pluginKv.set("github", "login", "me");
    f.engine.store.pluginKv.set("github", "settings", {
      reviews: false,
      dependabot: true,
      intervalMinutes: 30,
      merge: true,
      mergeMethod: "rebase",
    });
    await f.call("plugin.approve", { id: "github" }, "ui");

    expect(f.engine.store.pluginKv.get("github", "token")).toBeUndefined();
    expect(f.engine.store.pluginKv.get("github", "settings")).toBeUndefined();
    const file = join(f.home, "secrets", "github.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toContain(TOKEN);
    expect(await f.call("github.status", {}, "agent")).toMatchObject({
      connected: true,
      login: "me",
      settings: { reviews: false, intervalMinutes: 30, merge: true, mergeMethod: "rebase" },
    });
    const detail = await f.call<PluginDetail>("plugin.get", { id: "github" });
    expect(JSON.stringify(detail)).not.toContain(TOKEN);
    expect(detail.settings.values).toMatchObject({
      intervalMinutes: { value: 30, set: true },
      mergeMethod: { value: "rebase", set: true },
    });
    expect(detail.jobs).toMatchObject([{ id: "sync", everyMinutes: 30, lastRunAt: null }]);

    // A reload finds nothing left to move and keeps the token.
    await f.call("plugin.reload", { id: "github" });
    expect(await f.call("github.status", {}, "agent")).toMatchObject({ connected: true });
  });

  it("follows its declared settings through plugin.configure and runs its sync job on request", async () => {
    await f.call("plugin.approve", { id: "github" }, "ui");
    const jobs = async () => (await f.call<PluginDetail>("plugin.get", { id: "github" })).jobs;
    // Without a token the sync runs only on request.
    expect(await jobs()).toMatchObject([{ id: "sync", everyMinutes: 0, nextRunAt: null }]);
    await f.call("github.connect", { token: TOKEN }, "ui");
    expect(await jobs()).toMatchObject([{ id: "sync", everyMinutes: 15 }]);

    await f.call(
      "plugin.configure",
      { id: "github", values: { intervalMinutes: 5, merge: true } },
      "ui",
    );
    expect(await jobs()).toMatchObject([{ id: "sync", everyMinutes: 5 }]);
    expect(f.engine.commands.get("github.merge")).not.toBeNull();
    await expect(
      f.call("plugin.configure", { id: "github", values: { mergeMethod: "octopus" } }, "ui"),
    ).rejects.toMatchObject({ code: "invalid_input" });

    github.open = [pull(7, { requested_reviewers: [{ login: "me" }] })];
    expect(await f.call("plugin.run", { id: "github", job: "sync" }, "ui")).toMatchObject({
      lastError: null,
      running: false,
    });
    expect(await tasks()).toHaveLength(1);
    github.readable = false;
    expect(await f.call("plugin.run", { id: "github", job: "sync" }, "ui")).toMatchObject({
      lastError:
        "GitHub sync failed: demo: GitHub answered 404 for /repos/acme/demo/pulls: Not Found",
    });
  });
});
