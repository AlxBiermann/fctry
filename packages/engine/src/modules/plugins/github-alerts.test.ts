import { FctryError } from "@fctry/core";
import type { Actor } from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { improveModule } from "../improve/index.ts";
import { tasksModule } from "../tasks/index.ts";
import { fixture, gitIn } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { pluginsModule } from "./index.ts";

const TOKEN = "ghp_good";
const API = "https://api.github.com";
const REPO = "/repos/acme/demo";
const REPO_ID = 4242;
const HEAD = "a".repeat(40);
const MOVED_HEAD = "b".repeat(40);
/** Free text GitHub sends that must never come out of the connector. */
const SECRET = "SECRET-remote-text";
const CALLER: Actor = "plugin:github-security";

type Json = Record<string, unknown>;

interface Answer {
  ok: boolean;
  code?: string;
  message?: string;
  retryAt?: string | null;
  connectionId?: string;
  repo?: string;
  repoId?: string;
  defaultBranch?: string;
  revision?: string;
  alerts?: Json[];
  pulls?: Json[];
}

interface Status {
  connectionId: string | null;
  capabilities: Json;
  settings: Json;
  projects: { id: string; repo: string | null; dependabotAlerts: boolean }[];
}

function rawAlert(number: number, fields: Json = {}): Json {
  return {
    number,
    state: "open",
    created_at: "2026-11-01T10:00:00Z",
    updated_at: "2026-11-02T10:00:00.500+01:00",
    fixed_at: null,
    dismissed_comment: SECRET,
    url: `${API}${REPO}/dependabot/alerts/${String(number)}`,
    html_url: `https://github.com/acme/demo/security/dependabot/${String(number)}`,
    dependency: {
      package: { ecosystem: "npm", name: "lodash" },
      manifest_path: "package-lock.json",
      scope: "runtime",
      relationship: "transitive",
    },
    security_advisory: {
      ghsa_id: "GHSA-jf85-cpcp-j695",
      cve_id: "CVE-2019-10744",
      severity: "critical",
      summary: SECRET,
      description: SECRET,
    },
    security_vulnerability: {
      package: { ecosystem: "npm", name: "lodash" },
      severity: "critical",
      vulnerable_version_range: "< 4.17.12",
      first_patched_version: { identifier: "4.17.12" },
    },
    ...fields,
  };
}

/** An npm alert for `name` with the advisory fields GitHub always sends. */
function npmAlert(number: number, name: string, fields: Json = {}): Json {
  const base = rawAlert(number);
  return {
    ...base,
    dependency: { ...(base.dependency as Json), package: { ecosystem: "npm", name } },
    security_vulnerability: {
      ...(base.security_vulnerability as Json),
      package: { ecosystem: "npm", name },
    },
    ...fields,
  };
}

function rawPull(number: number, title: string, fields: Json = {}): Json {
  return {
    number,
    title,
    body: SECRET,
    draft: false,
    html_url: `https://github.com/acme/demo/pull/${String(number)}`,
    user: { login: "dependabot[bot]", type: "Bot" },
    head: {
      ref: `dependabot/npm_and_yarn/pr-${String(number)}`,
      repo: { id: REPO_ID },
      sha: MOVED_HEAD,
    },
    base: { ref: "main", repo: { id: REPO_ID } },
    labels: [],
    requested_reviewers: [],
    ...fields,
  };
}

/** api.github.com for acme/demo: GET only, two items per page. */
class FakeGitHub {
  /** The repository GitHub answers, one per read; the last one repeats. */
  repos: Json[] = [
    { id: REPO_ID, full_name: "acme/demo", default_branch: "main", description: SECRET },
  ];
  /** The default branch head, one per read; the last one repeats. */
  heads = [HEAD];
  alerts: Json[] = [];
  pulls: Json[] = [];
  files = new Map<number, Json[]>();
  commits = new Map<number, Json[]>();
  /** Answers instead of the routes below when it returns a response. */
  intercept: ((url: URL) => Response | undefined) | null = null;
  /** Every request: path and query. */
  requests: string[] = [];
  /** Every request that was not a GET. */
  writes: string[] = [];
  private repoReads = 0;
  private headReads = 0;
  private paused: {
    pathname: string;
    started: PromiseWithResolvers<undefined>;
    gate: PromiseWithResolvers<undefined>;
  } | null = null;

  /** Holds the next request for `pathname` until released. */
  pause(pathname: string) {
    const started = Promise.withResolvers<undefined>();
    const gate = Promise.withResolvers<undefined>();
    this.paused = { pathname, started, gate };
    return {
      started: started.promise,
      release: () => {
        gate.resolve(undefined);
      },
    };
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== API) throw new Error(`unexpected host ${url.origin}`);
    if ((init?.method ?? "GET") !== "GET") {
      this.writes.push(url.pathname);
      return Response.json({ message: "Not Found" }, { status: 404 });
    }
    this.requests.push(`${url.pathname}${url.search}`);
    const paused = this.paused;
    if (paused?.pathname === url.pathname) {
      this.paused = null;
      paused.started.resolve(undefined);
      await paused.gate.promise;
    }
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${TOKEN}`) {
      return Response.json({ message: "Bad credentials" }, { status: 401 });
    }
    return this.intercept?.(url) ?? this.answer(url);
  };

  private answer(url: URL): Response {
    const path = url.pathname;
    if (path === "/user") return Response.json({ login: "me" });
    if (path === REPO) {
      const repo = this.repos[Math.min(this.repoReads, this.repos.length - 1)];
      this.repoReads += 1;
      return Response.json(repo);
    }
    if (path === `${REPO}/git/ref/heads/main`) {
      const sha = this.heads[Math.min(this.headReads, this.heads.length - 1)];
      this.headReads += 1;
      return Response.json({ ref: "refs/heads/main", object: { type: "commit", sha } });
    }
    if (path === `${REPO}/dependabot/alerts`) {
      const after = url.searchParams.get("after");
      const start = after === null ? 0 : Number(after.slice(1));
      const next = start + 2;
      // GitHub names the next page by repository id and cursor.
      const link = `<${API}/repositories/${String(REPO_ID)}/dependabot/alerts?per_page=100&after=c${String(next)}>; rel="next"`;
      return Response.json(
        this.alerts.slice(start, next),
        next < this.alerts.length ? { headers: { link } } : {},
      );
    }
    const single = /^\/repos\/acme\/demo\/dependabot\/alerts\/(\d+)$/.exec(path);
    if (single !== null) {
      const found = this.alerts.find((alert) => alert.number === Number(single[1]));
      return found === undefined
        ? Response.json({ message: "Not Found" }, { status: 404 })
        : Response.json(found);
    }
    if (path === `${REPO}/pulls`) {
      const page = Number(url.searchParams.get("page") ?? "1");
      const link = `<${API}${REPO}/pulls?state=open&per_page=100&page=${String(page + 1)}>; rel="next"`;
      return Response.json(
        this.pulls.slice((page - 1) * 2, page * 2),
        page * 2 < this.pulls.length ? { headers: { link } } : {},
      );
    }
    const detail = /^\/repos\/acme\/demo\/pulls\/(\d+)\/(files|commits)$/.exec(path);
    if (detail !== null) {
      const number = Number(detail[1]);
      return Response.json((detail[2] === "files" ? this.files : this.commits).get(number) ?? []);
    }
    return Response.json({ message: "Not Found" }, { status: 404 });
  }
}

let f: Fixture;
let github: FakeGitHub;

const read = (input: Json = { project: "demo" }) =>
  f.call<Answer>("github.dependabot-alerts", input, CALLER);
const status = () => f.call<Status>("github.status", {}, "agent");
const optIn = (on: boolean) =>
  f.call(
    "plugin.configure",
    { id: "github", project: "demo", values: { dependabotAlerts: on } },
    "ui",
  );
async function connectAndOptIn() {
  await f.call("github.connect", { token: TOKEN }, "ui");
  await optIn(true);
}
const alertRequests = () => github.requests.filter((path) => path.includes("/dependabot/"));
const accessEvents = () =>
  f.engine.store.events
    .since(0, 1_000)
    .flatMap((event) =>
      event.type === "plugin.event" && event.data.name === "github.access_changed"
        ? [{ projectId: event.projectId, data: event.data.data }]
        : [],
    );

beforeEach(async () => {
  f = await fixture([tasksModule, improveModule, pluginsModule]);
  github = new FakeGitHub();
  vi.stubGlobal("fetch", github.fetch);
  gitIn(f.repo, "remote", "add", "origin", "git@github.com:acme/demo.git");
  await f.call("project.add", { path: f.repo });
  await f.call("plugin.approve", { id: "github" }, "ui");
});

afterEach(async () => {
  await f.cleanup();
  vi.unstubAllGlobals();
});

describe("github.dependabot-alerts", () => {
  it("advertises the capability, a connection id per connect and the opt-in per project, and announces access changes", async () => {
    const before = await status();
    expect(before).toMatchObject({
      connectionId: null,
      capabilities: { dependabotAlerts: 1 },
      projects: [{ id: "demo", repo: "acme/demo", dependabotAlerts: false }],
    });
    expect(before.settings).not.toHaveProperty("dependabotAlerts");
    expect(await f.call("plugin.settings", { id: "github" })).toMatchObject({
      projects: { demo: { dependabotAlerts: { value: false, set: false } } },
    });

    await f.call("github.connect", { token: TOKEN }, "ui");
    const first = (await status()).connectionId;
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect((await status()).connectionId).toBe(first);
    expect(first).not.toContain(TOKEN);
    await f.call("github.connect", { token: TOKEN }, "ui");
    const second = (await status()).connectionId;
    expect(second).not.toBe(first);

    await optIn(true);
    expect((await status()).projects).toMatchObject([{ id: "demo", dependabotAlerts: true }]);
    // Other settings do not change access.
    await f.call("plugin.configure", { id: "github", values: { intervalMinutes: 30 } }, "ui");

    await f.call("github.disconnect", {}, "ui");
    expect((await status()).connectionId).toBeNull();
    expect(accessEvents()).toEqual([
      { projectId: null, data: {} },
      { projectId: null, data: {} },
      { projectId: "demo", data: {} },
      { projectId: null, data: {} },
    ]);
  });

  it.each([true, false])(
    "does not grant a replacement checkout access after removal (connector enabled: %s)",
    async (enabled) => {
      await connectAndOptIn();
      if (!enabled) await f.call("plugin.disable", { id: "github" }, "ui");
      await f.call("project.remove", { id: "demo" }, "ui");
      const replacement = `${f.root}/replacement`;
      gitIn(f.root, "clone", "-q", f.repo, replacement);
      gitIn(replacement, "remote", "set-url", "origin", "git@github.com:acme/replacement.git");
      await f.call("project.add", { id: "demo", path: replacement });
      if (!enabled) await f.call("plugin.approve", { id: "github" }, "ui");
      expect((await status()).projects).toMatchObject([
        { repo: "acme/replacement", dependabotAlerts: false },
      ]);
      expect(await read()).toMatchObject({ ok: false, code: "disabled" });
      expect(github.requests).toEqual(["/user"]);
    },
  );

  it("answers the GitHub Security plugin only, not humans, agents, other plugins or MCP", async () => {
    await connectAndOptIn();
    for (const actor of ["ui", "cli", "agent", "system", "plugin:other"] as const) {
      const call = f.engine.invoke("github.dependabot-alerts", { project: "demo" }, actor);
      await expect(call).rejects.toBeInstanceOf(FctryError);
      await expect(call).rejects.toMatchObject({ code: "invalid_input" });
    }
    expect(f.engine.commands.get("github.dependabot-alerts")?.definition.mcp).toBe(false);
    for (const input of [
      { project: "demo", cursor: "abc" },
      { project: "demo", number: 0 },
      { project: "demo", number: 1.5 },
      { project: "" },
      { repo: "acme/other" },
    ]) {
      await expect(read(input)).rejects.toMatchObject({ code: "invalid_input" });
    }
    expect(alertRequests()).toEqual([]);
  });

  it("refuses without a token, the opt-in or a github.com origin before asking GitHub", async () => {
    expect(await read()).toEqual({
      ok: false,
      code: "disconnected",
      message: expect.any(String) as string,
      retryAt: null,
    });
    await f.call("github.connect", { token: TOKEN }, "ui");
    expect(await read()).toMatchObject({ ok: false, code: "disabled", retryAt: null });
    await optIn(true);
    expect(await read({ project: "nope" })).toMatchObject({ ok: false, code: "unmapped" });
    gitIn(f.repo, "remote", "set-url", "origin", "https://gitlab.com/acme/demo.git");
    expect(await read()).toMatchObject({ ok: false, code: "unmapped" });
    expect(github.requests).toEqual(["/user"]);
  });

  it("reads every alert of every state over all pages, normalized and bound to the repository", async () => {
    await connectAndOptIn();
    const base = rawAlert(3);
    github.alerts = [
      rawAlert(1, {
        dependency: {
          package: { ecosystem: "npm", name: "lodash" },
          manifest_path: "/package-lock.json",
          scope: "runtime",
          relationship: "transitive",
        },
      }),
      npmAlert(2, "minimist", {
        state: "fixed",
        fixed_at: "2026-11-03T08:00:00Z",
      }),
      {
        ...npmAlert(3, "@scope/dev-tool"),
        state: "dismissed",
        dependency: {
          package: { ecosystem: "npm", name: "@scope/dev-tool" },
          manifest_path: null,
          scope: "development",
        },
        security_advisory: { ...(base.security_advisory as Json), cve_id: null },
        security_vulnerability: {
          ...(base.security_vulnerability as Json),
          package: { ecosystem: "npm", name: "@scope/dev-tool" },
          severity: "moderate",
          first_patched_version: null,
        },
      },
      npmAlert(4, "axios", { state: "auto_dismissed" }),
      npmAlert(5, "qs"),
    ];

    const answer = await read();
    expect(answer).toMatchObject({
      ok: true,
      connectionId: (await status()).connectionId,
      repo: "acme/demo",
      repoId: "4242",
      defaultBranch: "main",
      revision: HEAD,
      pulls: [],
    });
    expect(answer.alerts?.[0]).toEqual({
      number: 1,
      state: "open",
      createdAt: "2026-11-01T10:00:00.000Z",
      updatedAt: "2026-11-02T09:00:00.500Z",
      fixedAt: null,
      severity: "critical",
      ecosystem: "npm",
      package: "lodash",
      manifest: "package-lock.json",
      scope: "runtime",
      relationship: "transitive",
      ghsa: "GHSA-jf85-cpcp-j695",
      cve: "CVE-2019-10744",
      cvss: null,
      range: "< 4.17.12",
      patched: "4.17.12",
      url: "https://github.com/acme/demo/security/dependabot/1",
      advisoryUrl: "https://github.com/advisories/GHSA-jf85-cpcp-j695",
    });
    expect(answer.alerts).toMatchObject([
      { number: 1 },
      { number: 2, state: "fixed", fixedAt: "2026-11-03T08:00:00.000Z", package: "minimist" },
      {
        number: 3,
        state: "dismissed",
        severity: "medium",
        manifest: "",
        scope: "development",
        relationship: "unknown",
        cve: null,
        patched: null,
      },
      { number: 4, state: "auto_dismissed" },
      { number: 5, state: "open", package: "qs" },
    ]);
    expect(JSON.stringify(answer)).not.toContain(SECRET);
    expect(alertRequests()).toEqual([
      `${REPO}/dependabot/alerts?state=open%2Cdismissed%2Cauto_dismissed%2Cfixed&per_page=100`,
      `${REPO}/dependabot/alerts?state=open%2Cdismissed%2Cauto_dismissed%2Cfixed&per_page=100&after=c2`,
      `${REPO}/dependabot/alerts?state=open%2Cdismissed%2Cauto_dismissed%2Cfixed&per_page=100&after=c4`,
    ]);
    expect(github.writes).toEqual([]);
  });

  it("reads the affected package and best available numeric CVSS score without retaining vectors", async () => {
    await connectAndOptIn();
    const base = rawAlert(1);
    github.alerts = [8.6, 12, null].map((score, i) =>
      rawAlert(i + 1, {
        dependency: { manifest_path: "package-lock.json" },
        security_advisory: {
          ...(base.security_advisory as Json),
          cvss_severities: {
            cvss_v4: { score, vector_string: SECRET },
            cvss_v3: { score: i === 1 ? 0 : null },
          },
        },
      }),
    );
    const answer = await read();
    expect(answer.alerts).toMatchObject([
      { package: "lodash", cvss: { version: "v4", score: 8.6 } },
      { cvss: { version: "v3", score: 0 } },
      { cvss: null },
    ]);
    expect(JSON.stringify(answer)).not.toContain(SECRET);
  });

  it("offers open Dependabot and Renovate pull requests for the packages of open alerts, with the files they change", async () => {
    await connectAndOptIn();
    github.alerts = [
      rawAlert(1),
      npmAlert(2, "minimist"),
      npmAlert(3, "axios", { state: "fixed", fixed_at: "2026-11-03T08:00:00Z" }),
    ];
    const npm = (ref: string) => ({ ref, repo: { id: REPO_ID }, sha: MOVED_HEAD });
    github.pulls = [
      rawPull(10, "build(deps): bump lodash from 4.17.11 to 4.17.21", {
        head: npm("dependabot/npm_and_yarn/lodash-4.17.21"),
      }),
      rawPull(11, "Bump the npm group with 2 updates", {
        head: npm("dependabot/npm_and_yarn/npm-1a2b3c"),
      }),
      rawPull(12, "chore(deps): update dependency lodash to v4.17.21", {
        user: { login: "renovate[bot]" },
        head: npm("renovate/lodash-4.x"),
      }),
      rawPull(13, "Bump axios from 0.21.0 to 1.7.4", {
        head: npm("dependabot/npm_and_yarn/axios"),
      }),
      rawPull(14, "Bump lodash from 4.17.11 to 4.17.21", {
        user: { login: "octocat" },
        head: npm("dependabot/npm_and_yarn/lodash"),
      }),
      rawPull(15, "Bump lodash from 4.17.11 to 4.17.21", {
        head: { ref: "dependabot/npm_and_yarn/lodash", repo: { id: 999 } },
      }),
      rawPull(16, "Bump lodash from 4.17.11 to 4.17.21", {
        head: npm("dependabot/npm_and_yarn/lodash"),
        base: { ref: "release", repo: { id: REPO_ID } },
      }),
      rawPull(17, "Bump lodash from 1.0.0 to 2.0.0", { head: npm("dependabot/pip/lodash") }),
    ];
    github.files.set(10, [{ filename: "package.json" }, { filename: "package-lock.json" }]);
    github.files.set(11, [{ filename: "package-lock.json" }]);
    github.files.set(12, [{ filename: "apps/web/package.json" }]);
    github.commits.set(11, [
      {
        commit: {
          message: [
            "Bump the npm group with 2 updates",
            "",
            "---",
            "updated-dependencies:",
            "- dependency-name: minimist",
            "  dependency-version: 1.2.8",
            "  dependency-type: direct:production",
            "- dependency-name: chalk",
            "  dependency-version: 5.0.0",
            "...",
          ].join("\n"),
        },
      },
    ]);

    const answer = await read();
    expect(answer.pulls).toEqual([
      {
        number: 10,
        url: "https://github.com/acme/demo/pull/10",
        headSha: MOVED_HEAD,
        package: "lodash",
        ecosystem: "npm",
        target: "4.17.21",
        manifests: ["package-lock.json", "package.json"],
      },
      {
        number: 11,
        url: "https://github.com/acme/demo/pull/11",
        headSha: MOVED_HEAD,
        package: "minimist",
        ecosystem: "npm",
        target: "1.2.8",
        manifests: ["package-lock.json"],
      },
      {
        number: 12,
        url: "https://github.com/acme/demo/pull/12",
        headSha: MOVED_HEAD,
        package: "lodash",
        ecosystem: "npm",
        target: "4.17.21",
        manifests: ["apps/web/package.json"],
      },
    ]);
    // Only candidates are read in detail; the title alone never names a group's packages.
    expect(github.requests.filter((path) => /\/pulls\/\d+\//.test(path))).toEqual([
      `${REPO}/pulls/10/files?per_page=100`,
      `${REPO}/pulls/11/commits?per_page=100`,
      `${REPO}/pulls/11/files?per_page=100`,
      `${REPO}/pulls/12/files?per_page=100`,
    ]);
    expect(JSON.stringify(answer)).not.toContain(SECRET);
  });

  it("reads one alert by number, with the pull requests of its package", async () => {
    await connectAndOptIn();
    github.alerts = [rawAlert(1), npmAlert(2, "axios", { state: "fixed" })];
    github.pulls = [rawPull(10, "Bump lodash from 4.17.11 to 4.17.21")];

    const one = await read({ project: "demo", number: 1 });
    expect(one).toMatchObject({ ok: true, alerts: [{ number: 1 }], pulls: [{ number: 10 }] });
    expect(one.alerts).toHaveLength(1);

    github.requests = [];
    expect(await read({ project: "demo", number: 2 })).toMatchObject({
      ok: true,
      alerts: [{ number: 2, state: "fixed" }],
      pulls: [],
    });
    expect(github.requests.some((path) => path.includes("/pulls"))).toBe(false);

    expect(await read({ project: "demo", number: 9 })).toMatchObject({
      ok: false,
      code: "incomplete",
    });
    github.intercept = (url) =>
      url.pathname.endsWith("/alerts/1") ? Response.json(rawAlert(7)) : undefined;
    expect(await read({ project: "demo", number: 1 })).toMatchObject({
      ok: false,
      code: "incomplete",
    });
  });

  const alertsPath = `${REPO}/dependabot/alerts`;
  it.each(["rel=next", 'type="application/json"; rel="next"; title="More"'])(
    "follows a Link with %s",
    async (params) => {
      await connectAndOptIn();
      github.intercept = (url) => {
        if (url.pathname !== alertsPath) return;
        if (url.searchParams.get("after") === "c1") return Response.json([rawAlert(2)]);
        return Response.json([rawAlert(1)], {
          headers: {
            link: `<${API}${alertsPath}?after=c1>; ${params}, <${API}${alertsPath}?after=c3>; rel="last"`,
          },
        });
      };
      expect((await read()).alerts?.map((a) => a.number)).toEqual([1, 2]);
    },
  );

  const malformed: [string, () => void][] = [
    [
      "a next relation with a broken quote",
      () => {
        github.intercept = (url) =>
          url.pathname === alertsPath
            ? Response.json([rawAlert(1)], {
                headers: { link: `<${API}${alertsPath}?after=c2>; title="more"; rel="next` },
              })
            : undefined;
      },
    ],
    [
      "a page that is not a list",
      () => {
        github.intercept = (url) =>
          url.pathname === alertsPath ? Response.json({ items: [] }) : undefined;
      },
    ],
    [
      "a page that is not JSON",
      () => {
        github.intercept = (url) =>
          url.pathname === alertsPath ? new Response("<html>busy</html>") : undefined;
      },
    ],
    [
      "conflicting package identities",
      () => {
        github.alerts = [
          rawAlert(1, { dependency: { package: { ecosystem: "npm", name: "other" } } }),
        ];
      },
    ],
    [
      "an unknown state",
      () => {
        github.alerts = [rawAlert(1, { state: "reopened" })];
      },
    ],
    [
      "a malformed advisory id",
      () => {
        const base = rawAlert(1);
        github.alerts = [
          rawAlert(1, {
            security_advisory: { ...(base.security_advisory as Json), ghsa_id: "GHSA-1; rm -rf" },
          }),
        ];
      },
    ],
    [
      "an alert of another repository",
      () => {
        github.alerts = [
          rawAlert(1, { html_url: "https://github.com/evil/demo/security/dependabot/1" }),
        ];
      },
    ],
    ...["../package.json", "//etc/passwd", "a/../../b", "a\\b"].map(
      (manifest): [string, () => void] => [
        `the manifest ${manifest}`,
        () => {
          const base = rawAlert(1);
          github.alerts = [
            rawAlert(1, {
              dependency: { ...(base.dependency as Json), manifest_path: manifest },
            }),
          ];
        },
      ],
    ),
    [
      "the same alert on two pages",
      () => {
        github.alerts = [rawAlert(1), rawAlert(2), rawAlert(1)];
      },
    ],
    [
      "a next page on another host",
      () => {
        github.alerts = [rawAlert(1)];
        github.intercept = (url) =>
          url.pathname === alertsPath
            ? Response.json([rawAlert(1)], {
                headers: { link: `<https://evil.example${alertsPath}?after=c1>; rel="next"` },
              })
            : undefined;
      },
    ],
    [
      "a next page of another repository",
      () => {
        github.intercept = (url) =>
          url.pathname === alertsPath
            ? Response.json([rawAlert(1)], {
                headers: {
                  link: `<${API}/repos/evil/demo/dependabot/alerts?after=c1>; rel="next"`,
                },
              })
            : undefined;
      },
    ],
    [
      "a next page that repeats",
      () => {
        let page = 0;
        github.intercept = (url) => {
          if (url.pathname !== alertsPath) return undefined;
          page += 1;
          return Response.json([rawAlert(page)], {
            headers: { link: `<${API}${alertsPath}?after=same>; rel="next"` },
          });
        };
      },
    ],
    [
      "a later page that fails",
      () => {
        github.alerts = [rawAlert(1), rawAlert(2), rawAlert(3)];
        github.intercept = (url) =>
          url.searchParams.get("after") === "c2"
            ? Response.json({ message: SECRET }, { status: 502 })
            : undefined;
      },
    ],
    [
      "a pull request of another repository",
      () => {
        github.alerts = [rawAlert(1)];
        github.pulls = [
          rawPull(10, "Bump lodash from 1.0.0 to 2.0.0", {
            html_url: "https://github.com/evil/demo/pull/10",
          }),
        ];
      },
    ],
  ];

  it.each(malformed)("fails the whole read on %s", async (_name, arrange) => {
    await connectAndOptIn();
    github.alerts = [rawAlert(1)];
    arrange();
    const answer = await read();
    expect(answer).toEqual({
      ok: false,
      code: "incomplete",
      message: expect.any(String) as string,
      retryAt: null,
    });
    expect(answer.message).not.toContain(SECRET);
  });

  const refusals: [string, (url: URL) => Response | undefined, string][] = [
    [
      "a rejected token",
      (url) => (url.pathname === REPO ? Response.json({}, { status: 401 }) : undefined),
      "disconnected",
    ],
    [
      "a repository the token cannot see",
      (url) =>
        url.pathname === REPO ? Response.json({ message: SECRET }, { status: 404 }) : undefined,
      "denied",
    ],
    [
      "alerts the token may not read",
      (url) =>
        url.pathname === alertsPath
          ? Response.json({ message: `${SECRET} Resource not accessible` }, { status: 403 })
          : undefined,
      "denied",
    ],
    [
      "a moved repository",
      (url) =>
        url.pathname === REPO
          ? new Response(null, {
              status: 301,
              headers: { location: `${API}/repositories/${String(REPO_ID)}` },
            })
          : undefined,
      "unmapped",
    ],
    [
      "another repository under the name",
      (url) =>
        url.pathname === REPO
          ? Response.json({ id: 7, full_name: "acme/renamed", default_branch: "main" })
          : undefined,
      "unmapped",
    ],
    [
      "a server error",
      (url) => (url.pathname === alertsPath ? new Response(SECRET, { status: 500 }) : undefined),
      "incomplete",
    ],
  ];

  it.each(refusals)("answers %s with a generic failure", async (_name, intercept, code) => {
    await connectAndOptIn();
    github.alerts = [rawAlert(1)];
    github.intercept = intercept;
    const answer = await read();
    expect(answer).toMatchObject({ ok: false, code, retryAt: null });
    expect(JSON.stringify(answer)).not.toContain(SECRET);
  });

  it("waits as long as GitHub's rate limit asks", async () => {
    await connectAndOptIn();
    github.alerts = [rawAlert(1)];
    const limited = async (response: () => Response) => {
      github.intercept = (url) => (url.pathname === alertsPath ? response() : undefined);
      const before = Date.now();
      const answer = await read();
      return { answer, before, after: Date.now() };
    };

    const retry = await limited(() =>
      Response.json({ message: SECRET }, { status: 429, headers: { "retry-after": "120" } }),
    );
    expect(retry.answer).toMatchObject({ ok: false, code: "rate_limit" });
    const at = Date.parse(retry.answer.retryAt ?? "");
    expect(at).toBeGreaterThanOrEqual(retry.before + 120_000);
    expect(at).toBeLessThanOrEqual(retry.after + 120_000);
    expect(JSON.stringify(retry.answer)).not.toContain(SECRET);

    const reset = Math.floor(Date.now() / 1000) + 600;
    const primary = await limited(() =>
      Response.json(
        { message: "API rate limit exceeded" },
        {
          status: 403,
          headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) },
        },
      ),
    );
    expect(primary.answer).toMatchObject({
      ok: false,
      code: "rate_limit",
      retryAt: new Date(reset * 1000).toISOString(),
    });

    const secondary = await limited(() =>
      Response.json({ message: "You have exceeded a secondary rate limit." }, { status: 403 }),
    );
    expect(secondary.answer).toMatchObject({ ok: false, code: "rate_limit" });
    const later = Date.parse(secondary.answer.retryAt ?? "");
    expect(later).toBeGreaterThanOrEqual(secondary.before + 60_000);
    expect(later).toBeLessThanOrEqual(secondary.after + 60_000);
  });

  it("fails when the repository or its default branch changes during the read", async () => {
    await connectAndOptIn();
    github.alerts = [rawAlert(1)];
    github.heads = [HEAD, MOVED_HEAD];
    expect(await read()).toMatchObject({ ok: false, code: "incomplete" });

    github = new FakeGitHub();
    vi.stubGlobal("fetch", github.fetch);
    github.alerts = [rawAlert(1)];
    github.repos = [
      { id: REPO_ID, full_name: "acme/demo", default_branch: "main" },
      { id: REPO_ID + 1, full_name: "acme/demo", default_branch: "main" },
    ];
    expect(await read()).toMatchObject({ ok: false, code: "incomplete" });
  });

  it("stops a read when the connection or the opt-in changes meanwhile", async () => {
    await connectAndOptIn();
    github.alerts = [rawAlert(1)];

    const held = github.pause(alertsPath);
    const reading = f.engine.invoke("github.dependabot-alerts", { project: "demo" }, CALLER);
    await held.started;
    await optIn(false);
    await optIn(true);
    held.release();
    expect(await reading).toMatchObject({ ok: false, code: "disabled" });

    const again = github.pause(alertsPath);
    const next = f.engine.invoke("github.dependabot-alerts", { project: "demo" }, CALLER);
    await again.started;
    await f.call("github.connect", { token: TOKEN }, "ui");
    again.release();
    expect(await next).toMatchObject({ ok: false, code: "disconnected" });
    expect((await status()).connectionId).toBeTypeOf("string");
    expect(await read()).toMatchObject({ ok: true });
  });
});
