import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Brief, GateView, TaskSummary } from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentsModule } from "../agents/index.ts";
import { gateModule } from "../gate/index.ts";
import { tasksModule } from "../tasks/index.ts";
import { fixture, gitIn, SPEC, type Fixture } from "../tasks/test-helpers.ts";
import { pluginsModule } from "./index.ts";

const stamp = "2025-01-03T00:00:00Z";
const prUrl = "https://github.com/acme/demo/pull/42";
function alert(number = 1, manifest = "package-lock.json") {
  return {
    number,
    state: "open",
    created_at: stamp,
    updated_at: stamp,
    fixed_at: null as string | null,
    html_url: `https://github.com/acme/demo/security/dependabot/${String(number)}`,
    dependency: {
      package: { ecosystem: "npm", name: "example-lib" },
      manifest_path: manifest,
      scope: "runtime",
      relationship: "direct",
    },
    security_advisory: {
      ghsa_id: "GHSA-2345-6789-cfgh",
      cve_id: null as string | null,
      severity: "high",
      description: "DO NOT COPY",
    },
    security_vulnerability: {
      severity: "high",
      vulnerable_version_range: ">= 2.0.0, < 2.4.3",
      first_patched_version: { identifier: "2.4.3" } as { identifier: string } | null,
    },
  };
}

class Feed {
  repoId = 91;
  revision = "";
  alerts = [alert()];
  error = 0;
  missing = false;
  pull = false;
  pullOnDetail = false;
  headSha = "b".repeat(40);
  files = ["package.json", "package-lock.json"];
  lists = 0;
  reads = 0;
  fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== "https://api.github.com" || (init?.method ?? "GET") !== "GET")
      throw new Error("Unexpected request");
    return Promise.resolve(this.answer(url.pathname));
  };
  answer(path: string) {
    if (path === "/user") return Response.json({ login: "reader" });
    const name = path.split("/")[3];
    const endpoint = path.slice(`/repos/acme/${String(name)}`.length);
    if (!endpoint)
      return Response.json({
        id: this.repoId,
        full_name: `acme/${String(name)}`,
        default_branch: "main",
      });
    if (endpoint === "/git/ref/heads/main")
      return Response.json({
        ref: "refs/heads/main",
        object: { type: "commit", sha: this.revision },
      });
    if (endpoint === "/dependabot/alerts") {
      this.lists++;
      if (this.error || name === "other")
        return Response.json(
          { message: "DO NOT COPY" },
          {
            status: this.error || 403,
            headers: this.error === 429 ? { "retry-after": "120" } : {},
          },
        );
      return Response.json(this.missing ? [] : this.alerts);
    }
    if (endpoint.startsWith("/dependabot/alerts/")) {
      this.reads++;
      if (this.pullOnDetail) this.pull = true;
      const single = this.alerts.find((a) => String(a.number) === endpoint.split("/").at(-1));
      return single ? Response.json(single) : Response.json({}, { status: 404 });
    }
    if (endpoint === "/pulls")
      return Response.json(
        this.pull
          ? [
              {
                number: 42,
                html_url: prUrl,
                title: "Bump example-lib from 2.4.0 to 2.4.3",
                user: { login: "dependabot[bot]" },
                head: {
                  ref: "dependabot/npm_and_yarn/example-lib-2.4.3",
                  sha: this.headSha,
                  repo: { id: this.repoId },
                },
                base: { ref: "main" },
              },
            ]
          : [],
      );
    if (endpoint === "/pulls/42/files")
      return Response.json(this.files.map((filename) => ({ filename })));
    throw new Error(`Unexpected endpoint: ${path}`);
  }
}

interface Row {
  project: string;
  number: number;
  token: string;
  action: string;
  canPrepare: boolean;
  work: { id: string | null; pr: { number: number; state: string } | null } | null;
}
interface View {
  connector: string;
  vulnerabilities: { ghsa: string; cve: string | null; occurrences: Row[] }[];
  projects: { id: string; state: string; syncedAt: string | null }[];
}
let f: Fixture;
let github: Feed;
const plugin = "github-security";
const list = (input: Record<string, string> = {}) =>
  f.call<View>("github-security.list", input, "ui");
const sync = () => f.call<View>("github-security.sync", {}, "ui");
const tasks = () => f.call<TaskSummary[]>("task.list", {});
const optIn = (project = "demo", value = true) =>
  f.call("plugin.configure", { id: "github", project, values: { dependabotAlerts: value } }, "ui");
async function connect() {
  await f.call("plugin.approve", { id: "github" }, "ui");
  await f.call("github.connect", { token: "reader-fixture" }, "ui");
}
async function enabled() {
  await connect();
  await optIn();
  return sync();
}
function prepare({ project, number, token }: Row, approach = "bump", pull?: number) {
  return f.call<{ ok: boolean; href: string | null; message: string }>(
    "github-security.prepare",
    { project, number, token, approach, pull },
    "ui",
  );
}
function first(view: View) {
  const row = view.vulnerabilities[0]?.occurrences[0];
  if (!row) throw new Error(JSON.stringify(view));
  return row;
}

beforeEach(async () => {
  f = await fixture([tasksModule, gateModule, agentsModule, pluginsModule]);
  github = new Feed();
  vi.stubGlobal("fetch", github.fetch);
  const dependencies = { "example-lib": "^2.4.0" };
  writeFileSync(join(f.repo, "package.json"), JSON.stringify({ name: "demo", dependencies }));
  writeFileSync(
    join(f.repo, "package-lock.json"),
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { dependencies },
        "node_modules/example-lib": {
          version: "2.4.0",
          resolved: "https://registry.npmjs.org/example-lib/-/example-lib-2.4.0.tgz",
        },
      },
    }),
  );
  mkdirSync(join(f.repo, ".fctry"), { recursive: true });
  writeFileSync(
    join(f.repo, ".fctry", "gate.json"),
    JSON.stringify({
      schema: 1,
      checks: [{ id: "proof", run: "test -f ok.txt", fix: "Provide evidence" }],
    }),
  );
  gitIn(f.repo, "add", ".");
  gitIn(f.repo, "commit", "-q", "-m", "dependency");
  gitIn(f.repo, "remote", "add", "origin", "git@github.com:acme/demo.git");
  github.revision = gitIn(f.repo, "rev-parse", "HEAD");
  await f.call("project.add", { path: f.repo });
  await f.call("plugin.approve", { id: plugin }, "ui");
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await f.cleanup();
});

describe("GitHub Security", () => {
  it("requires an active connection and explicit access on every read, including cached views", async () => {
    expect((await list()).connector).toBe("missing");
    await connect();
    expect((await sync()).projects[0]?.state).toBe("disabled");
    expect(github.lists).toBe(0);
    await optIn();
    const row = first(await sync());
    await expect(f.call("github-security.list", {}, "agent")).rejects.toMatchObject({
      code: "forbidden_actor",
    });
    await expect(
      f.call(
        "github-security.prepare",
        { project: "demo", number: 1, approach: "bump", token: row.token },
        "agent",
      ),
    ).rejects.toMatchObject({ code: "forbidden_actor" });
    await optIn("demo", false);
    expect((await list()).vulnerabilities).toEqual([]);
    await optIn();
    expect((await list()).vulnerabilities).toEqual([]);
    expect((await prepare(row)).ok).toBe(false);
    await sync();
    gitIn(f.repo, "remote", "set-url", "origin", "git@github.com:acme/other.git");
    expect((await list()).vulnerabilities).toEqual([]);
    gitIn(f.repo, "remote", "set-url", "origin", "git@github.com:acme/demo.git");
    await f.call("github.disconnect", {}, "ui");
    expect(await list()).toMatchObject({ connector: "disconnected", vulnerabilities: [] });
    expect(await tasks()).toEqual([]);
  });

  it("invalidates the entire connection and cached snapshots when a single project receives a 401", async () => {
    const other = join(f.root, "other");
    gitIn(f.root, "clone", "-q", f.repo, other);
    gitIn(other, "remote", "set-url", "origin", "https://github.com/acme/demo.git");
    await f.call("project.add", { path: other });
    await connect();
    await optIn();
    await optIn("other");
    const initial = await sync();
    expect(initial.vulnerabilities).toMatchObject([
      {
        ghsa: "GHSA-2345-6789-cfgh",
        cve: null,
        occurrences: [{ project: "demo" }, { project: "other" }],
      },
    ]);
    expect((await list({ project: "other" })).vulnerabilities).toMatchObject([
      { occurrences: [{ project: "other" }] },
    ]);
    github.error = 401;
    await f.call("github-security.sync", { project: "demo" }, "ui");
    expect(await list()).toMatchObject({ connector: "disconnected", vulnerabilities: [] });
    expect(f.engine.store.pluginKv.list(plugin, "snapshot:")).toEqual([]);
    await f.call("plugin.reload", { id: "github" }, "ui");
    expect(await f.call("github.status", {})).toMatchObject({
      connected: false,
      connectionId: null,
      rejected: true,
    });
    const before = github.lists;
    await sync();
    expect(github.lists).toBe(before);
    github.error = 0;
    await f.call("github.connect", { token: "reader-fixture" }, "ui");
    expect((await list()).vulnerabilities).toEqual([]);
    expect((await sync()).vulnerabilities[0]?.occurrences.map((row) => row.project)).toEqual([
      "demo",
      "other",
    ]);
  });

  it("never exposes an authenticated dependency spec in storage or the Security response", async () => {
    const dependencies = { "example-lib": "git+https://user:PRIVATE-SENTINEL@example.test/lib" };
    writeFileSync(join(f.repo, "package.json"), JSON.stringify({ dependencies }));
    writeFileSync(
      join(f.repo, "package-lock.json"),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { "": { dependencies }, "node_modules/example-lib": { version: "2.4.0" } },
      }),
    );
    gitIn(f.repo, "commit", "-qam", "authenticated source");
    github.revision = gitIn(f.repo, "rev-parse", "HEAD");
    const view = await enabled();
    expect(first(view)).toMatchObject({ action: "decision", canPrepare: false });
    expect(JSON.stringify(view)).not.toContain("PRIVATE-SENTINEL");
    expect(JSON.stringify(f.engine.store.pluginKv.get(plugin, "snapshot:demo"))).not.toContain(
      "PRIVATE-SENTINEL",
    );
  });

  it("isolates denied projects, retries missing numbers and refuses incomplete or rate-limited coverage", async () => {
    const other = join(f.root, "other");
    gitIn(f.root, "clone", "-q", f.repo, other);
    gitIn(other, "remote", "set-url", "origin", "https://github.com/acme/other.git");
    await f.call("project.add", { path: other });
    await connect();
    await optIn();
    await optIn("other");
    const current = await sync();
    expect(current.projects.find((p) => p.id === "other")?.state).toBe("denied");
    expect(first(current).action).toBe("bump");
    expect(JSON.stringify(current)).not.toContain("DO NOT COPY");
    github.missing = true;
    expect(first(await sync()).number).toBe(1);
    expect(github.reads).toBe(1);
    github.alerts = [];
    const failed = await sync();
    expect(failed.vulnerabilities).toEqual([]);
    const coverage = failed.projects.find((p) => p.id === "demo");
    expect(coverage?.state).toBe("incomplete");
    expect(coverage?.syncedAt).toBeTypeOf("string");
    github.error = 429;
    expect((await sync()).projects[0]?.state).toBe("rate_limit");
    const before = github.lists;
    await sync();
    expect(github.lists).toBe(before);
    expect(await tasks()).toEqual([]);
  });

  it("rejects a stale repository, revision, or changed advisory instead of confirming the old scope", async () => {
    let row = first(await enabled());
    github.repoId++;
    expect((await prepare(row)).ok).toBe(false);
    row = first(await list());
    github.revision = "a".repeat(40);
    expect((await prepare(row)).ok).toBe(false);
    github.revision = gitIn(f.repo, "rev-parse", "HEAD");
    row = first(await sync());
    const changed = alert();
    changed.security_vulnerability.first_patched_version = null;
    github.alerts = [changed];
    expect((await prepare(row)).ok).toBe(false);
    const current = first(await list());
    expect(current.canPrepare).toBe(false);
    expect((await prepare(current)).ok).toBe(false);
    expect(await tasks()).toEqual([]);
  });

  it("counts a CVE once across aliases and manifests without losing a second vulnerability of the same package", async () => {
    const current = alert(2, "apps/site/package-lock.json");
    current.security_advisory.cve_id = "CVE-2026-1234";
    const alias = alert(3, "apps/docs/package-lock.json");
    alias.security_advisory.cve_id = current.security_advisory.cve_id;
    alias.security_advisory.ghsa_id = "GHSA-6789-2345-cfgh";
    const another = alert(4);
    another.security_advisory.ghsa_id = "GHSA-2345-6789-jmpq";
    github.alerts = [alert(), current, alias, another, alert(5)];
    const view = await enabled();
    expect(view.vulnerabilities).toMatchObject([
      {
        cve: "CVE-2026-1234",
        occurrences: [
          { manifest: "package-lock.json", covers: ["CVE-2026-1234", "GHSA-2345-6789-jmpq"] },
          { manifest: "apps/site/package-lock.json" },
          { manifest: "apps/docs/package-lock.json" },
        ],
      },
      { ghsa: "GHSA-2345-6789-jmpq", cve: null, occurrences: [{ project: "demo" }] },
    ]);
    expect(await tasks()).toEqual([]);
  });

  it("reuses one Fix for compatible alerts and simultaneous confirmations, not for another manifest", async () => {
    github.alerts = [alert(), alert(2, "package.json"), alert(3, "apps/site/package-lock.json")];
    const current = await enabled();
    expect(await tasks()).toEqual([]);
    const row = first(current);
    expect(row).toMatchObject({
      target: "2.4.3",
      covers: ["GHSA-2345-6789-cfgh"],
      installed: "2.4.0",
    });
    const results = await Promise.all([prepare(row), prepare(row)]);
    expect(results.map((r) => r.href)).toEqual([
      "/build/X-1?project=demo",
      "/build/X-1?project=demo",
    ]);
    expect((await tasks()).map((t) => t.id)).toEqual(["X-1"]);
    expect((await list({ task: "X-1" })).vulnerabilities).toMatchObject([
      { occurrences: [{ number: 1 }, { number: 2 }] },
    ]);
    expect(
      (await sync()).vulnerabilities[0]?.occurrences.find((r) => r.number === 3)?.work,
    ).toBeNull();
    expect(await f.call("agent.list", {})).toEqual([]);
    await f.call("settings.set", {
      agents: {
        "core/fix": {
          runtime: { worker: { kind: "acp", command: join(f.root, "missing-agent") } },
        },
      },
    });
    await expect(f.call("agent.start", { id: "X-1" })).rejects.toMatchObject({ code: "conflict" });
    expect((await prepare(row)).href).toBe("/build/X-1?project=demo");
    expect(await tasks()).toHaveLength(1);
    await f.call("task.cancel", { id: "X-1" });
    expect((await prepare(row)).ok).toBe(false);
    const next = first(await list());
    expect(next).toMatchObject({ action: "replan", previous: [{ id: "X-1" }] });
    expect((await prepare(next)).href).toBe("/build/X-2?project=demo");
  });

  it.each([false, true])(
    "reconciles an update PR first returned with the individual alert (omitted from list: %s)",
    async (missing) => {
      const row = first(await enabled());
      github.pullOnDetail = true;
      github.missing = missing;
      expect((await prepare(row)).ok).toBe(false);
      expect(first(await list())).toMatchObject({
        action: "confirm",
        candidates: [{ pr: { number: 42 } }],
      });
      expect(await tasks()).toEqual([]);
    },
  );

  it("refuses a replay after the approved target or the set of affected alerts changes", async () => {
    const row = first(await enabled());
    await prepare(row);
    const changed = alert();
    changed.security_vulnerability.vulnerable_version_range = "< 2.4.7";
    changed.security_vulnerability.first_patched_version = { identifier: "2.4.7" };
    github.alerts = [changed];
    expect((await prepare(row)).ok).toBe(false);
    expect(first(await list())).toMatchObject({
      action: "reconsider",
      work: { id: "X-1" },
      target: "2.4.7",
      canPrepare: false,
      canPlan: false,
    });
    github.alerts = [alert(), alert(2, "package.json")];
    const current = await sync();
    for (const entry of current.vulnerabilities.flatMap((v) => v.occurrences)) {
      expect(entry).toMatchObject({
        action: "reconsider",
        work: { id: "X-1" },
        covers: ["GHSA-2345-6789-cfgh"],
      });
    }
    expect((await prepare(row)).ok).toBe(false);
    expect((await tasks()).map((t) => t.id)).toEqual(["X-1"]);
  });

  it("keeps a reopened older Fix as owner and surfaces conflicting live attempts", async () => {
    await prepare(first(await enabled()));
    await f.call("task.cancel", { id: "X-1" });
    await prepare(first(await list()));
    await f.call("task.cancel", { id: "X-2" });
    const stale = first(await list());
    await f.call("task.reopen", { id: "X-1" }, "ui");
    const owner = first(await list());
    expect(owner).toMatchObject({
      action: "existing",
      work: { id: "X-1" },
      canPrepare: false,
      canPlan: false,
    });
    expect((await prepare(stale)).ok).toBe(false);
    await f.call("task.reopen", { id: "X-2" }, "ui");
    const conflict = first(await list());
    expect(conflict).toMatchObject({
      action: "reconsider",
      work: { id: "X-2" },
      previous: [{ id: "X-1" }],
    });
    expect((await prepare(conflict, "plan")).ok).toBe(false);
    expect(await tasks()).toHaveLength(2);
  });

  it("links a confirmed update to the existing Maintain task, never to a fork or a second branch", async () => {
    github.pull = true;
    writeFileSync(
      join(f.repo, "package-lock.json"),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { "example-lib": "^2.4.0" } },
          "node_modules/example-lib": { version: "2.4.3" },
        },
      }),
    );
    gitIn(f.repo, "commit", "-qam", "update example-lib");
    github.headSha = gitIn(f.repo, "rev-parse", "HEAD");
    const add = (url: string) =>
      f.call("task.create", {
        project: "demo",
        process: "core/maintain",
        title: "Update",
        input: {
          pr: { number: 42, url, author: "dependabot[bot]", headRef: "deps" },
          update: {
            ecosystem: "npm",
            package: "example-lib",
            from: "2.4.0",
            to: "2.4.3",
            semver: "patch",
          },
        },
      });
    await add(prUrl);
    await add("https://github.com/other/demo/pull/42");
    const row = first(await enabled());
    expect(row).toMatchObject({
      action: "existing",
      work: { id: "M-1", href: "/maintain/M-1?project=demo", pr: { number: 42 } },
    });
    expect((await prepare(row)).ok).toBe(false);
    expect((await list({ task: "M-2" })).vulnerabilities).toEqual([]);
    await f.call("pr.set", { id: "M-1", number: 42, url: prUrl, state: "closed" }, "agent");
    github.pull = false;
    expect(first(await sync())).toMatchObject({
      action: "replan",
      previous: [{ id: "M-1", pr: { state: "closed" } }],
    });
    expect(await tasks()).toHaveLength(2);
  });

  it("requires confirmation for an uncertain external PR and invalidates it on a push or changed files", async () => {
    github.pull = true;
    github.headSha = github.revision;
    const row = first(await enabled());
    expect(row.action).toBe("confirm");
    expect((await prepare(row, "link", 12)).ok).toBe(false);
    expect(await prepare(row, "link", 42)).toMatchObject({ ok: true, href: null });
    expect(first(await sync())).toMatchObject({
      action: "existing",
      work: { id: null, pr: { number: 42 } },
    });
    github.headSha = "c".repeat(40);
    expect((await prepare(row, "link", 42)).ok).toBe(false);
    const pushed = first(await list());
    expect(pushed).toMatchObject({ action: "confirm", work: null });
    expect((await prepare(pushed, "link", 42)).ok).toBe(true);
    github.files = ["apps/unrelated/package.json"];
    expect(first(await sync()).work).toBeNull();
    expect(await tasks()).toEqual([]);
  });

  it("restores a paused Fix when its planning task is cancelled", async () => {
    await prepare(first(await enabled()));
    const fix = await f.call<Brief>("task.start", { id: "X-1" }, "agent");
    await f.call(
      "task.pause",
      {
        id: "X-1",
        sessionId: fix.sessionId,
        handover: { summary: "Migration", done: [], next: ["Plan"], files: [], openQuestions: [] },
      },
      "agent",
    );
    await prepare(first(await list()), "plan");
    expect(first(await list())).toMatchObject({ action: "existing", work: { id: "F-1" } });
    await f.call("task.cancel", { id: "F-1" });
    const restored = first(await list());
    expect(restored).toMatchObject({
      action: "existing",
      work: { id: "X-1", status: "paused" },
      canPrepare: false,
      canPlan: true,
    });
    expect((await prepare(restored)).ok).toBe(false);
    expect(await tasks()).toHaveLength(2);
  });

  it("escalates a paused bump to Refine, then follows the approved Build and its private ticket", async () => {
    await prepare(first(await enabled()));
    const id = "X-1";
    const fix = await f.call<Brief>("task.start", { id }, "agent");
    expect(fix.task.ticket?.body).toContain(">= 2.0.0, < 2.4.3");
    expect(fix.task.ticket?.body).not.toContain("DO NOT COPY");
    expect(fix.task.ticket?.url).toBeUndefined();
    expect(fix.notes.find((note) => note.plugin === plugin)?.text).toContain("offline");
    await f.call(
      "task.pause",
      {
        id,
        sessionId: fix.sessionId,
        handover: {
          summary: "Migration needed",
          done: [],
          next: ["Plan compatibility"],
          files: [],
          openQuestions: [],
        },
      },
      "agent",
    );
    const paused = first(await list());
    expect((await prepare(paused, "plan")).href).toBe("/refine/F-1?project=demo");
    const plan = { id: "F-1" };
    await f.call("task.start", plan, "agent");
    await f.call("spec.set", { ...plan, markdown: SPEC }, "agent");
    await f.call("task.advance", plan, "agent");
    await expect(
      f.call("task.advance", { ...plan, to: "approved" }, "agent"),
    ).rejects.toMatchObject({ code: "guard_failed" });
    await f.call("task.advance", { ...plan, to: "approved" }, "ui");
    expect(first(await list({ task: "F-1" })).work?.id).toBe("B-1");
    expect(first(await list({ task: "B-1" })).work?.id).toBe("B-1");
    const build = await f.call<Brief>("task.start", { id: "B-1" }, "agent");
    expect(build.task.ticket?.source).toBe("github-security:91");
    expect(build.notes.find((note) => note.plugin === plugin)?.text).toContain(
      "approved migration",
    );
  });

  it("keeps gate, review and merge separate from the alert state and allows a distinct regression attempt", async () => {
    await prepare(first(await enabled()));
    const id = "X-1";
    const worker = await f.call<Brief>("task.start", { id }, "agent");
    const cwd = worker.task.worktree?.path ?? "";
    await f.call("spec.set", { id, markdown: SPEC }, "agent");
    async function check() {
      await f.call("task.advance", { id }, "agent");
      return (await f.call<GateView>("gate.get", { id, wait: true })).run?.green;
    }
    expect(await check()).toBe(false);
    expect(first(await list()).work).toMatchObject({ stage: "fixing", gate: "failing" });
    writeFileSync(join(cwd, "ok.txt"), "ok\n");
    gitIn(cwd, "add", ".");
    gitIn(cwd, "commit", "-q", "-m", "update");
    expect(await check()).toBe(true);
    const reviewer = await f.call<Brief>("task.start", { id, role: "reviewer" }, "agent");
    expect(reviewer.notes.find((note) => note.plugin === plugin)?.text).toContain(
      "Independently verify",
    );
    await f.call(
      "review.submit",
      { id, sessionId: reviewer.sessionId, verdict: "approve", findings: [] },
      "agent",
    );
    const pr = { id, number: 42, url: prUrl };
    await f.call("pr.set", { ...pr, state: "open" }, "agent");
    expect(first(await list()).work).toMatchObject({
      gate: "passing",
      review: "approve",
      pr: { state: "open" },
    });
    await f.call("pr.set", { ...pr, state: "merged" }, "agent");
    expect(first(await list()).action).toBe("verification");
    expect(first(await sync()).action).toBe("replan");
    github.alerts = [{ ...alert(), state: "fixed", fixed_at: stamp }];
    expect(first(await sync())).toMatchObject({ state: "fixed", action: "closed", canPlan: false });
    github.alerts = [alert()];
    const again = first(await sync());
    expect(again).toMatchObject({ action: "replan", previous: [{ id, pr: { state: "merged" } }] });
    expect((await prepare(again)).href).toBe("/build/X-2?project=demo");
  });
});
