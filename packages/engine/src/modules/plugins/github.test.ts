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
import { improveModule } from "../improve/index.ts";
import { tasksModule } from "../tasks/index.ts";
import { CORE_PLUGIN_DIR, fixture, gitIn } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { pluginsModule } from "./index.ts";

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

/** api.github.com for the account `me` with the one repository acme/demo, two pulls per page. */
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
  /** Commits the base is ahead, by head sha. */
  behind = new Map<string, number>();
  /** False while the token cannot read the repository. */
  readable = true;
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
    if (url.pathname === `${REPO}/pulls`) {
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
      const open = this.open.find((candidate) => candidate.number === number);
      return Response.json(
        open === undefined
          ? { ...pull(number, {}), state: "closed", merged: this.gone.get(number) === true }
          : { ...open, state: "open", merged: false, mergeable: !this.conflicted.has(number) },
      );
    }
    const compare = /^\/repos\/acme\/demo\/compare\/main\.\.\.(\w+)$/.exec(url.pathname);
    if (compare !== null) {
      return Response.json({ behind_by: this.behind.get(compare[1] ?? "") ?? 0 });
    }
    const commit = /^\/repos\/acme\/demo\/commits\/(\w+)\/(check-runs|status)$/.exec(url.pathname);
    if (commit !== null) {
      return Response.json(
        commit[2] === "status"
          ? { state: "pending", statuses: [] }
          : { check_runs: this.checks.get(commit[1] ?? "") ?? [] },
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
      actions: [],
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

    expect(f.engine.store.pluginKv.list("github")).toEqual(["login"]);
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
