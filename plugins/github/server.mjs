// @ts-check
/**
 * The GitHub connector. Runs inside the fctry daemon. With a personal access token it reads the
 * open pull requests of every project whose `origin` is a github.com repository and creates
 *   - a Review task for each pull request that waits for the token owner's review,
 *   - a Maintain task for each Dependabot pull request, and keeps its CI steps, merge conflicts,
 *     staleness and merge state current, as it does for the pull request of a Build or Fix task.
 * It only reads from GitHub, unless the setting `merge` is on: then a human can approve and
 * merge the pull request of a Maintain task. The token is a plugin secret; what comes in, how
 * often and how to merge are declared settings; the sync is the scheduled job `sync`, also run
 * by the board button `Sync with GitHub` and when a board is opened after a while without one.
 * Opening a task's page, or its button `Sync with GitHub`, reads its pull request at once. Each
 * sync ends with the plugin event `github.synced`.
 * For the GitHub Security plugin alone, `github.dependabot-alerts` reads the Dependabot alerts of
 * a project a human opted in with the project setting `dependabotAlerts` (see alerts.mjs). A
 * connect, a disconnect and a change of that opt-in emit `github.access_changed`.
 */
/** @import { PluginServerApi, Task, TaskDetail, Project } from "@fctry/plugin-sdk" */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { AlertsError, readDependabot } from "./alerts.mjs";

const run = promisify(execFile);

const API = "https://api.github.com";
const DEPENDABOT = "dependabot[bot]";
const REQUEST_TIMEOUT_MS = 20_000;
const NOT_CONNECTED =
  "No token is saved. Add a personal access token in Settings, Plugins, GitHub connector.";
/** Opening one of these boards syncs when the last sync is older than `BOARD_SYNC_AFTER_MS`. */
const SYNCED_BOARDS = new Set(["core/review", "core/maintain", "core/build", "core/fix"]);
const BOARD_SYNC_AFTER_MS = 5 * 60_000;
/** Tasks with their own pull request, including updates brought in outside the connector. */
const FOLLOWED = new Set(["core/maintain", "core/build", "core/fix"]);

/** Dependabot's branch segment for an ecosystem, where fctry names it differently. */
const ECOSYSTEMS = /** @type {Record<string, string>} */ ({ npm_and_yarn: "npm" });
/** The only caller of `github.dependabot-alerts`. */
const ALERTS_CALLER = "plugin:github-security";
/** The project setting by which a human lets that caller read a project's alerts. */
const ALERTS_OPT_IN = "dependabotAlerts";

/**
 * The declared settings (`settings` in fctry-plugin.json) shared by every project.
 * @typedef {object} GitHubSettings
 * @property {boolean} reviews
 * @property {boolean} dependabot
 * @property {number} intervalMinutes
 * @property {boolean} merge
 * @property {"squash" | "merge" | "rebase"} mergeMethod
 */

/**
 * @typedef {object} Repo
 * @property {string} owner
 * @property {string} name
 */

/**
 * What one sync did in one project.
 * @typedef {object} ProjectSync
 * @property {string} project
 * @property {string | null} repo
 * @property {{ id: string, kind: string, number: number, title: string }[]} created
 * @property {number} updated how many tasks' pull request state changed
 * @property {string | null} error
 */

/**
 * @typedef {object} Sync
 * @property {string} at
 * @property {ProjectSync[]} projects
 * @property {string | null} error
 */
/** Check run conclusions that make CI `failing`. */
const FAILED = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure"]);
/** CI states from the one that decides the sum to the one that does not. */
const WORST_FIRST = ["failing", "pending", "unknown", "passing"];
/**
 * `mergeable_state` values without a known block. `behind`, `blocked`, `dirty`, `draft`,
 * `unstable`, `unknown` and any other value keep a pull request from counting as mergeable.
 */
const UNBLOCKED = new Set(["clean", "has_hooks"]);

/** A request GitHub refused or that never reached it; `status` is 0 without an answer. */
class GitHubError extends Error {
  /**
   * @param {string} message
   * @param {number} status
   */
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/**
 * `{owner, name}` of a github.com remote URL; null for any other host.
 * @param {string} url
 * @returns {Repo | null}
 */
function parseRemote(url) {
  const match =
    /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
      url.trim(),
    );
  const name = match?.[2];
  return match?.[1] === undefined || name === undefined || name === "." || name === ".."
    ? null
    : { owner: match[1], name };
}

/**
 * The GitHub repository behind a checkout's `origin`; null without one.
 * @param {string} repoPath
 */
async function repoOf(repoPath) {
  try {
    const { stdout } = await run("git", ["-C", repoPath, "remote", "get-url", "origin"]);
    return parseRemote(stdout);
  } catch {
    // git exits non-zero when the repository has no remote named origin.
    return null;
  }
}

/**
 * Calls an API path (`/user`) with the token: a GET, or `send.method` with `send.body` as JSON.
 * Throws a GitHubError unless GitHub answers 2xx.
 * @param {string} token
 * @param {string} path
 * @param {{ method: string, body: unknown }} [send]
 * @returns {Promise<Response>}
 */
async function request(token, path, send) {
  let response;
  try {
    response = await fetch(`${API}${path}`, {
      method: send?.method ?? "GET",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "fctry-github-connector",
        "x-github-api-version": "2022-11-28",
        ...(send === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(send === undefined ? {} : { body: JSON.stringify(send.body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new GitHubError(
      `GitHub could not be reached: ${error instanceof Error ? error.message : String(error)}`,
      0,
    );
  }
  if (response.ok) return response;
  if (response.status === 401) {
    throw new GitHubError("GitHub rejected the token (401). Save a valid token.", 401);
  }
  const body = await response.json().catch(() => null);
  const reason = typeof body?.message === "string" ? `: ${body.message}` : "";
  throw new GitHubError(
    `GitHub answered ${String(response.status)} for ${path.split("?")[0]}${reason}`,
    response.status,
  );
}

/**
 * Every item of a paginated list, following `Link: rel="next"` inside the API only.
 * @param {string} token
 * @param {string} path
 * @returns {Promise<any[]>}
 */
async function getAll(token, path) {
  const items = [];
  for (let next = /** @type {string | null} */ (path); next !== null;) {
    const response = await request(token, next);
    items.push(...(await response.json()));
    next = nextPage(response);
  }
  return items;
}

/**
 * The API path of the page after `response`, from `Link: rel="next"` inside the API only.
 * @param {Response} response
 */
function nextPage(response) {
  const link = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1];
  return link?.startsWith(`${API}/`) === true ? link.slice(API.length) : null;
}

/**
 * Every item under `key` of a paginated answer like `{ total_count, check_runs }`, and whether
 * they are all: false when GitHub counts more than its pages held or gives no count.
 * @param {string} token
 * @param {string} path
 * @param {string} key
 * @returns {Promise<{ items: any[], complete: boolean }>}
 */
async function getAllOf(token, path, key) {
  const items = [];
  /** @type {unknown} */
  let total;
  for (let next = /** @type {string | null} */ (path); next !== null;) {
    const response = await request(token, next);
    const body = await response.json();
    if (!Array.isArray(body?.[key])) {
      throw new GitHubError(`GitHub answered without ${key} for ${path.split("?")[0]}.`, 0);
    }
    items.push(...body[key]);
    total ??= body.total_count;
    next = nextPage(response);
  }
  return { items, complete: typeof total === "number" && items.length >= total };
}

/**
 * A github.com pull request page must name exactly the number we will ask for.
 * @param {unknown} url
 * @param {number} number
 */
function pullBase(url, number) {
  if (typeof url !== "string") return null;
  const match = /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+)\/pull\/(\d+)\/?$/.exec(url.trim());
  if (
    match?.[1] === undefined ||
    match[2] === undefined ||
    match[2] === "." ||
    match[2] === ".." ||
    match[3] !== String(number)
  ) {
    return null;
  }
  return `/repos/${match[1]}/${match[2]}`;
}

/**
 * Use the reported pull request, else the one in the input. Its URL names the repository
 * (a fork's pull request can be in its upstream). Only a missing URL permits using origin.
 * @param {Task} task
 * @param {Project} project
 * @param {string} [originBase] already known during a project sync
 */
async function taskPull(task, project, originBase) {
  const input = /** @type {{ pr?: { number?: number, url?: string } } | null} */ (task.input);
  const pr = task.pr ?? input?.pr;
  const number = pr?.number;
  if (number === undefined || !Number.isSafeInteger(number) || number < 1) return null;
  if (pr?.url !== undefined) {
    const base = pullBase(pr.url, number);
    return base === null ? null : { base, number };
  }
  if (originBase !== undefined) return { base: originBase, number };
  const repo = await repoOf(project.repoPath);
  return repo === null ? null : { base: `/repos/${repo.owner}/${repo.name}`, number };
}

/**
 * A pull request as `GET /pulls/<number>` answers it, with `mergeable` and `merged`.
 * @param {string} token
 * @param {string} base
 * @param {number} number
 * @returns {Promise<any>}
 */
async function getPull(token, base, number) {
  const path = `${base}/pulls/${String(number)}`;
  const pull = await (await request(token, path)).json();
  // The repository may answer under a new name after a rename; the number must still match.
  if (pull.number !== number) {
    throw new GitHubError(`GitHub returned a different pull request for ${path}.`, 0);
  }
  if (pull.state !== "open" && pull.state !== "closed") {
    throw new GitHubError(`GitHub did not report the state of ${path}.`, 0);
  }
  return pull;
}

/**
 * `major`, `minor` or `patch` for the first version part that differs; `unknown` otherwise.
 * @param {string} from
 * @param {string} to
 */
function semverBump(from, to) {
  /** @param {string} version */
  const parts = (version) =>
    /(\d+)(?:\.(\d+))?(?:\.(\d+))?/
      .exec(version)
      ?.slice(1)
      .map((part) => Number(part ?? 0));
  const before = parts(from);
  const after = parts(to);
  if (before === undefined || after === undefined) return "unknown";
  const at = [0, 1, 2].find((index) => before[index] !== after[index]);
  return at === undefined ? "unknown" : (["major", "minor", "patch"][at] ?? "unknown");
}

/**
 * The `update` of a Maintain task from a Dependabot title (`Bump zod from 4.0.5 to 4.1.0`,
 * `build(deps): bump the dev group with 3 updates`) and branch (`dependabot/npm_and_yarn/...`).
 * @param {string} title
 * @param {string} headRef
 */
function parseUpdate(title, headRef) {
  const segment = headRef.split("/")[1] ?? "";
  const ecosystem = ECOSYSTEMS[segment] ?? segment;
  const single = /\b(?:bump|update) (\S+)(?: requirement)? from (.+?) to (.+?)(?: in \S+)?$/i.exec(
    title,
  );
  const [, name, from, to] = single ?? [];
  if (name !== undefined && from !== undefined && to !== undefined) {
    return { ecosystem, package: name, from, to, semver: semverBump(from, to) };
  }
  const group = /\bthe (\S+) group\b/i.exec(title);
  return {
    ecosystem,
    package: group === null ? title : `${group[1]} group`,
    from: "",
    to: "",
    semver: "unknown",
  };
}

/**
 * What a Maintain task shows of an open pull request (`pull` as `GET /pulls/<number>` answers):
 * its CI steps with the page of each run, their sum, whether it has merge conflicts, how many
 * commits its base is ahead (above 0 it is stale) and whether it is mergeable. A fact GitHub
 * has not worked out yet is left out (`pr.set` keeps the last one); `mergeable` is true only
 * when every fact is known and GitHub reports it open, not a draft and mergeable without a
 * known block. With steps that were not all read, CI is not `passing` but `unknown`.
 * @param {string} token
 * @param {string} base
 * @param {any} pull
 * @returns {Promise<{ complete: boolean, facts: { ci: string, checks: { name: string, state: string, url?: string }[], conflicts?: boolean, behind?: number, mergeable: boolean } }>}
 */
async function healthOf(token, base, pull) {
  const sha = pull.head.sha;
  const commit = `${base}/commits/${sha}`;
  const runs = await getAllOf(token, `${commit}/check-runs?per_page=100`, "check_runs");
  const statuses = await getAllOf(token, `${commit}/status?per_page=100`, "statuses");
  const baseRef = pull.base.ref.split("/").map(encodeURIComponent).join("/");
  const compared = await (await request(token, `${base}/compare/${baseRef}...${sha}`)).json();
  // Two steps may share a name (a job that ran again): the worse state stands for both.
  /** @type {Map<string, { name: string, state: string, url?: string }>} */
  const steps = new Map();
  /**
   * @param {string} name
   * @param {string} state
   * @param {unknown} url
   */
  const add = (name, state, url) => {
    const known = steps.get(name);
    if (known !== undefined && WORST_FIRST.indexOf(state) >= WORST_FIRST.indexOf(known.state)) {
      return;
    }
    const linked = typeof url === "string" && url !== "";
    steps.set(name, linked ? { name, state, url } : { name, state });
  };
  for (const check of runs.items) {
    // Neutral and skipped jobs do not block a PR, but neither proves a green CI run.
    if (check.conclusion === "skipped" || check.conclusion === "neutral") continue;
    add(
      check.name,
      check.status !== "completed"
        ? "pending"
        : FAILED.has(check.conclusion)
          ? "failing"
          : check.conclusion === "success"
            ? "passing"
            : "unknown",
      check.html_url,
    );
  }
  for (const status of statuses.items) {
    add(
      status.context,
      status.state === "success" ? "passing" : status.state === "pending" ? "pending" : "failing",
      status.target_url,
    );
  }
  const checks = [...steps.values()];
  const complete = runs.complete && statuses.complete;
  const sum = WORST_FIRST.find((state) => checks.some((check) => check.state === state));
  // A step that was not read may be failing.
  const ci = sum === undefined || (sum === "passing" && !complete) ? "unknown" : sum;
  // `mergeable` is null while GitHub still works it out; the next sync has the answer.
  const conflicts = typeof pull.mergeable === "boolean" ? !pull.mergeable : undefined;
  const behind =
    Number.isSafeInteger(compared?.behind_by) && compared.behind_by >= 0
      ? /** @type {number} */ (compared.behind_by)
      : undefined;
  const mergeable =
    complete &&
    behind !== undefined &&
    pull.state === "open" &&
    pull.draft === false &&
    pull.mergeable === true &&
    UNBLOCKED.has(pull.mergeable_state);
  return {
    complete,
    facts: {
      ci,
      checks,
      ...(conflicts === undefined ? {} : { conflicts }),
      ...(behind === undefined ? {} : { behind }),
      mergeable,
    },
  };
}

/**
 * A pull request as a `task.import` entry of `core/maintain` or `core/review`.
 * @param {Repo} repo
 * @param {any} pull
 * @param {"maintain" | "review"} kind
 */
function newTask(repo, pull, kind) {
  const pr = {
    number: pull.number,
    url: pull.html_url,
    headRef: pull.head.ref,
    author: pull.user?.login ?? "ghost",
  };
  return {
    process: `core/${kind}`,
    title: pull.title,
    ticket: {
      source: `github:${repo.owner}/${repo.name}#${String(pull.number)}`,
      url: pull.html_url,
      externalId: String(pull.number),
      title: pull.title,
      body: pull.body ?? "",
      labels: pull.labels.map((/** @type {{ name: string }} */ label) => label.name),
    },
    input:
      kind === "maintain"
        ? { pr, update: parseUpdate(pull.title, pull.head.ref) }
        : { pr: { ...pr, title: pull.title, baseRef: pull.base.ref } },
  };
}

/**
 * Every failure of a sync as lines; empty when it went through.
 * @param {Sync} sync
 */
function failuresOf(sync) {
  return [
    sync.error,
    ...sync.projects.map((entry) =>
      entry.error === null ? null : `${entry.project}: ${entry.error}`,
    ),
  ]
    .filter((line) => line !== null)
    .join("\n");
}

/**
 * What `github.sync` answers: the sync, plus `ok`, `message` and `lines` for the board action
 * that runs it.
 * @param {Sync} sync
 */
function syncAnswer(sync) {
  const failures = failuresOf(sync);
  const lines = sync.projects
    .filter((entry) => entry.repo !== null && entry.error === null)
    .map(
      (entry) =>
        `${entry.repo ?? entry.project}: ${String(entry.created.length)} new task${entry.created.length === 1 ? "" : "s"}.`,
    );
  return failures === ""
    ? { ...sync, ok: true, lines }
    : { ...sync, ok: false, message: failures.split("\n")[0] ?? failures, lines };
}

/** @param {PluginServerApi} fctry */
export default function register(fctry) {
  const { z } = fctry;

  // Before 0.2 the token and the settings were kept in plugin_kv: move them once.
  const oldToken = fctry.kv.get("token");
  if (typeof oldToken === "string") fctry.secrets.set("token", oldToken);
  fctry.kv.delete("token");
  const oldSettings = fctry.kv.get("settings");
  if (typeof oldSettings === "object" && oldSettings !== null) {
    fctry.settings.set(/** @type {Record<string, boolean | number | string>} */ (oldSettings));
  }
  fctry.kv.delete("settings");

  const settings = () =>
    /** @type {GitHubSettings} */ (/** @type {unknown} */ (fctry.settings.get()));
  /** @param {string} projectId */
  const alertsAllowed = (projectId) => fctry.settings.get(projectId)[ALERTS_OPT_IN] === true;
  /** @type {Map<string, number>} Invalidate even a grant switched off and back on during a read. */
  const grants = new Map();
  // An absent id predates this connector. A null id means GitHub rejected the saved token.
  // Keep the secret until a human disconnects or replaces it, but never retry it on reload.
  const savedToken = () => fctry.secrets.get("token");
  if (savedToken() === undefined) fctry.kv.delete("connectionId");
  else if (fctry.kv.get("connectionId") === undefined) fctry.kv.set("connectionId", randomUUID());
  const connectionId = () => {
    const id = fctry.kv.get("connectionId");
    return typeof id === "string" ? id : null;
  };
  const token = () => (connectionId() === null ? undefined : savedToken());
  /**
   * Tells listeners (`github.access_changed`) to drop what they read with the old access.
   * @param {string | null} projectId
   */
  function accessChanged(projectId) {
    try {
      fctry.emit("access_changed", {}, projectId === null ? {} : { projectId });
    } catch (error) {
      fctry.log("github.access_changed was not emitted", error);
    }
  }
  // Task reads run independently of the scheduled job. A disconnect invalidates even a
  // request using the same token as a later reconnect.
  let connection = 0;
  /** A 401 invalidates every project of this connection, never a later reconnect.
   * @param {number} started */
  function rejectConnection(started) {
    if (started !== connection) return;
    connection += 1;
    fctry.kv.set("connectionId", null);
    accessChanged(null);
    schedule();
  }
  /** @param {number} started */
  function requireCurrent(started) {
    if (started !== connection)
      throw new GitHubError("The GitHub connection changed. Sync again.", 0);
  }
  const lastSync = () => /** @type {Sync | undefined} */ (fctry.kv.get("lastSync"));
  /**
   * @param {string} projectId
   * @param {number | string} number
   */
  const prKey = (projectId, number) => `pr:${projectId}:${String(number)}`;

  /** What the commands answer: never the token itself. */
  async function status() {
    const projects = [];
    for (const project of /** @type {Project[]} */ (await fctry.call("project.list", {}))) {
      const repo = await repoOf(project.repoPath);
      projects.push({
        id: project.id,
        name: project.name,
        repo: repo === null ? null : `${repo.owner}/${repo.name}`,
        dependabotAlerts: alertsAllowed(project.id),
      });
    }
    // The per-project opt-in is in `projects`, not among the settings of every project.
    const shared = /** @type {Record<string, unknown>} */ ({ ...settings() });
    delete shared[ALERTS_OPT_IN];
    return {
      connected: token() !== undefined,
      rejected: connectionId() === null && savedToken() !== undefined,
      login: /** @type {string | undefined} */ (fctry.kv.get("login")) ?? null,
      connectionId: connectionId(),
      capabilities: { dependabotAlerts: 1 },
      settings: shared,
      projects,
      lastSync: lastSync() ?? null,
    };
  }

  /**
   * `github.dependabot-alerts`: the Dependabot alerts of a project opted in by a human, with the
   * open dependency update pull requests for them, or why not. Answers only generic messages.
   * @param {string} projectId
   * @param {number | undefined} number
   */
  async function dependabotAlerts(projectId, number) {
    /**
     * @param {import("./alerts.mjs").FailureCode} code
     * @param {string} message
     * @param {string | null} [retryAt]
     */
    const failed = (code, message, retryAt = null) => ({ ok: false, code, message, retryAt });
    const started = connection;
    const saved = token();
    const id = connectionId();
    const grant = grants.get(projectId);
    if (saved === undefined || id === null) return failed("disconnected", NOT_CONNECTED);
    const projects = /** @type {Project[]} */ (await fctry.call("project.list", {}));
    const project = projects.find((candidate) => candidate.id === projectId);
    if (project === undefined) return failed("unmapped", "The project is not known to fctry.");
    if (!alertsAllowed(project.id)) {
      return failed(
        "disabled",
        `Dependabot alerts are off for ${project.name}. Turn them on in the project settings of the GitHub connector.`,
      );
    }
    const repo = await repoOf(project.repoPath);
    if (repo === null) {
      return failed("unmapped", `The origin of ${project.name} is not a github.com repository.`);
    }
    const check = () => {
      if (connection !== started || token() !== saved) {
        throw new AlertsError("disconnected", "The GitHub connection changed. Read again.");
      }
      if (grants.get(projectId) !== grant || !alertsAllowed(project.id)) {
        throw new AlertsError("disabled", `Dependabot alert access changed for ${project.name}.`);
      }
    };
    try {
      const read = await readDependabot({
        token: saved,
        owner: repo.owner,
        name: repo.name,
        number,
        check,
      });
      check();
      return { ok: true, connectionId: id, ...read };
    } catch (error) {
      if (!(error instanceof AlertsError)) throw error;
      if (error.code === "disconnected") rejectConnection(started);
      return failed(error.code, error.message, error.retryAt);
    }
  }

  /**
   * `maintain`, `review` or null (not wanted) for an open pull request.
   * @param {any} pull
   * @param {string | undefined} login
   * @returns {"maintain" | "review" | null}
   */
  function kindOf(pull, login) {
    const wanted = settings();
    if (pull.user?.login === DEPENDABOT) return wanted.dependabot ? "maintain" : null;
    const asked = pull.requested_reviewers.some(
      (/** @type {{ login: string }} */ reviewer) => reviewer.login === login,
    );
    return wanted.reviews && asked && !pull.draft ? "review" : null;
  }

  /**
   * Reports what GitHub says of a task's pull request (`pull` as `getPull` answers it): merged
   * or closed, else open with its CI steps, merge conflicts, staleness and whether it is
   * mergeable. Calls `pr.set` only when that differs from `known`, the last report. Answers one
   * sentence for a person and whether it reported a change.
   * @param {string} token
   * @param {string} base
   * @param {string} taskId
   * @param {Task["pr"]} known
   * @param {any} pull
   * @param {number} [started]
   * @returns {Promise<{ line: string, changed: boolean }>}
   */
  async function report(token, base, taskId, known, pull, started = connection) {
    requireCurrent(started);
    const name = `#${String(pull.number)}`;
    if (pull.state !== "open") {
      const state = pull.merged === true ? "merged" : "closed";
      const changed = known?.state !== state;
      if (changed) {
        await fctry.call("pr.set", {
          id: taskId,
          number: pull.number,
          url: pull.html_url,
          state,
          ifPr: known,
        });
      }
      return { line: `${name} was ${state} on GitHub.`, changed };
    }
    const { facts: health } = await healthOf(token, base, pull);
    requireCurrent(started);
    // A fact GitHub has not worked out (left out of `health`) keeps its last value in fctry.
    const reported = /** @type {Record<string, unknown>} */ (known ?? {});
    const changed =
      known?.state !== "open" ||
      Object.entries(health).some(
        ([key, value]) => JSON.stringify(reported[key]) !== JSON.stringify(value),
      );
    if (changed) {
      await fctry.call("pr.set", {
        id: taskId,
        number: pull.number,
        url: pull.html_url,
        state: "open",
        ifPr: known,
        ...health,
      });
    }
    const behind = health.behind ?? 0;
    const facts = [
      `checks ${health.ci}`,
      ...(pull.draft === true ? ["draft"] : []),
      ...(health.conflicts === true
        ? ["merge conflicts"]
        : health.conflicts === undefined
          ? ["merge conflicts not known yet"]
          : []),
      ...(behind > 0 ? [`${String(behind)} commits behind ${pull.base.ref}`] : []),
      ...(pull.mergeable_state === "blocked" ? ["merging blocked on GitHub"] : []),
    ];
    return { line: `${name} is open: ${facts.join(", ")}.`, changed };
  }

  /**
   * Takes `mergeable` back from the open pull requests of `tasks` that GitHub could not be read
   * for now: a `true` must not outlast the facts it stood on. Writes only for a task that still
   * claims it, so a failure that lasts writes once.
   * @param {Task[]} tasks
   */
  async function withdraw(tasks) {
    for (const task of tasks) {
      const pr = task.pr;
      if (pr?.state !== "open" || pr.mergeable !== true) continue;
      if (task.status === "done" || task.status === "cancelled") continue;
      await fctry.call("pr.set", {
        id: task.id,
        number: pr.number,
        url: pr.url,
        state: "open",
        ifPr: pr,
        mergeable: false,
      });
    }
  }

  /**
   * `withdraw` for the Maintain, Build and Fix tasks of each project.
   * @param {string[]} projectIds
   */
  async function withdrawProjects(projectIds) {
    for (const project of projectIds) {
      const listed = /** @type {Task[]} */ (await fctry.call("task.list", { project }));
      await withdraw(
        listed.filter(
          (task) =>
            FOLLOWED.has(task.process_id) &&
            task.pr !== null &&
            pullBase(task.pr.url, task.pr.number) !== null,
        ),
      );
    }
  }

  /**
   * Brings the tasks of a project's pull requests up to date. A tracked pull request has a
   * `pr:<project>:<number>` entry, kept while it is open so a cancelled task is not created
   * again. Maintain tasks get the CI steps, merge conflicts and staleness, and so do Build and
   * Fix tasks whose agent reported an open pull request (read in the repository its URL names);
   * once the pull request is reported as merged or closed, its entry ends.
   * A GitHub failure for one pull request is kept as an error line and the others go on.
   * @param {string} token
   * @param {string | undefined} base
   * @param {Project} project
   * @param {Set<number>} open
   * @returns {Promise<{ updated: number, errors: string[] }>}
   */
  async function refresh(token, base, project, open) {
    let updated = 0;
    /** @type {string[]} */
    const errors = [];
    /**
     * @param {Task} task
     * @param {{ key: string, number: number, kind: string }} [tracked]
     */
    const follow = async (task, tracked) => {
      const target = await taskPull(task, project, base);
      // A manual update can name another host. Do not query GitHub or change its facts.
      if (tracked === undefined && task.process_id === "core/maintain" && target === null) return;
      if (target === null || (tracked !== undefined && tracked.number !== target.number)) {
        errors.push(`${task.id}: Invalid or conflicting GitHub pull request number or URL.`);
        await withdraw([task]);
        return;
      }
      const { base: repoBase, number } = target;
      const review = tracked?.kind === "review";
      // The project's open list says nothing about a same-numbered pull in another repository.
      if (review && repoBase.toLowerCase() === base?.toLowerCase() && open.has(number)) return;
      try {
        const pull = await getPull(token, repoBase, number);
        if (review) {
          if (pull.state === "open") return;
          const state = pull.merged === true ? "merged" : "closed";
          await fctry.call("task.note", {
            id: task.id,
            text: `The pull request was ${state} on GitHub.`,
          });
        } else if ((await report(token, repoBase, task.id, task.pr, pull)).changed) {
          updated += 1;
        }
        // Keep tracking an open pull or a failed lookup, even if it wasn't in origin's list.
        if (tracked !== undefined && pull.state !== "open") fctry.kv.delete(tracked.key);
      } catch (error) {
        if (!(error instanceof GitHubError) || error.status === 401) throw error;
        errors.push(`${task.id}: ${error.message}`);
        await withdraw([task]);
      }
    };
    const prefix = prKey(project.id, "");
    /** @type {Map<string, Task>} */
    const tasks = new Map();
    const listed = /** @type {Task[]} */ (await fctry.call("task.list", { project: project.id }));
    for (const task of listed) tasks.set(task.id, task);
    /** @param {Task | undefined} task */
    const isLive = (task) =>
      task !== undefined && task.status !== "done" && task.status !== "cancelled";
    for (const key of fctry.kv.list(prefix)) {
      const entry = /** @type {{ task: string, kind: string } | undefined} */ (fctry.kv.get(key));
      if (entry === undefined) continue;
      const { task: taskId, kind } = entry;
      const number = Number(key.slice(prefix.length));
      const task = tasks.get(taskId);
      if (task === undefined || !isLive(task)) {
        if (task === undefined || (base !== undefined && !open.has(number))) fctry.kv.delete(key);
        continue;
      }
      tasks.delete(taskId);
      await follow(task, { key, number, kind });
    }
    for (const task of tasks.values()) {
      if (!FOLLOWED.has(task.process_id) || !isLive(task)) continue;
      // A manually imported update can have just input.pr until its first successful read.
      if (task.pr === null ? task.process_id !== "core/maintain" : task.pr.state !== "open")
        continue;
      await follow(task);
    }
    return { updated, errors };
  }

  /**
   * `github.refresh` and opening a task's page: reads the pull request of a Maintain, Build or
   * Fix task from GitHub at once and reports it. Refused, with the reason, for a task without
   * one in a github.com repository, a finished task and a Review task (the sync follows those).
   * @param {string} taskId
   */
  async function refreshTask(taskId) {
    const started = connection;
    /** @param {string} message */
    const refused = (message) => ({ ok: false, message });
    const saved = token();
    if (saved === undefined) return refused(NOT_CONNECTED);
    const task = /** @type {TaskDetail} */ (await fctry.call("task.get", { id: taskId }));
    if (!FOLLOWED.has(task.process_id)) {
      return refused(`${taskId} is not a Maintain, Build or Fix task.`);
    }
    if (task.status === "done" || task.status === "cancelled") {
      return refused(`${taskId} is ${task.status}.`);
    }
    const target = await taskPull(task, task.project);
    if (target === null) {
      await withdraw([task]);
      return refused(`${taskId} has no pull request in a github.com repository.`);
    }
    const { base, number } = target;
    try {
      const { line } = await report(
        saved,
        base,
        task.id,
        task.pr,
        await getPull(saved, base, number),
        started,
      );
      return { ok: true, lines: [line] };
    } catch (error) {
      if (connection === started) await withdraw([task]);
      if (!(error instanceof GitHubError)) throw error;
      if (error.status === 401) rejectConnection(started);
      return refused(error.message);
    }
  }

  /**
   * Approves the pull request of a Maintain task and merges it. Refused, with the reason, while
   * it has merge conflicts or its CI is failing or still running: without a branch protection
   * GitHub would merge it all the same.
   * @param {string} taskId
   */
  async function merge(taskId) {
    const started = connection;
    /** @param {string} message */
    const refused = (message) => ({ ok: false, message });
    const saved = token();
    if (saved === undefined) return refused(NOT_CONNECTED);
    const task = /** @type {TaskDetail} */ (await fctry.call("task.get", { id: taskId }));
    if (task.process_id !== "core/maintain") return refused(`${taskId} is not a Maintain task.`);
    /** @param {string} message */
    const blocked = async (message) => {
      if (connection === started) await withdraw([task]);
      return refused(message);
    };
    const target = await taskPull(task, task.project);
    if (target === null) {
      return blocked(`${taskId} has no pull request in a github.com repository.`);
    }
    const { base, number } = target;
    const name = `#${String(number)}`;
    const path = `${base}/pulls/${String(number)}`;
    try {
      const pull = await getPull(saved, base, number);
      requireCurrent(started);
      if (pull.state !== "open") {
        await report(saved, base, task.id, task.pr, pull, started);
        if (pull.merged === true) return { ok: true, lines: [`${name} is already merged.`] };
        return refused(`${name} is closed on GitHub.`);
      }
      if (pull.draft === true) return blocked(`${name} is a draft.`);
      if (typeof pull.mergeable !== "boolean") {
        return blocked(
          `GitHub is still working out whether ${name} can be merged. Try again in a moment.`,
        );
      }
      if (!pull.mergeable) {
        return blocked(`${name} has merge conflicts with ${pull.base.ref}. Rebase it first.`);
      }
      const { facts: health, complete } = await healthOf(saved, base, pull);
      requireCurrent(started);
      if (health.ci === "failing" || health.ci === "pending") {
        const steps = health.checks
          .filter((check) => check.state === health.ci)
          .map((check) => check.name)
          .join(", ");
        await fctry.call("pr.set", {
          id: taskId,
          number,
          url: pull.html_url,
          state: "open",
          ifPr: task.pr,
          ...health,
        });
        return refused(
          health.ci === "failing"
            ? `CI of ${name} is failing: ${steps}.`
            : `CI of ${name} is still running: ${steps}. Merge when it has finished.`,
        );
      }
      // A repository without CI is distinct from checks we could not read or interpret.
      if (!complete || (health.ci === "unknown" && health.checks.length > 0)) {
        return blocked(`CI of ${name} could not be verified. Sync again before merging.`);
      }
      // Both name the commit that was checked: a push in between refuses the merge.
      const sha = pull.head.sha;
      const method = settings().mergeMethod;
      await request(saved, `${path}/reviews`, {
        method: "POST",
        body: { event: "APPROVE", commit_id: sha },
      });
      requireCurrent(started);
      const merged = await (
        await request(saved, `${path}/merge`, {
          method: "PUT",
          body: { merge_method: method, sha },
        })
      ).json();
      if (merged.merged !== true) return blocked(`GitHub did not confirm the merge of ${name}.`);
      await fctry.call("pr.set", {
        id: taskId,
        number,
        url: pull.html_url,
        state: "merged",
        ifPr: task.pr,
      });
      return { ok: true, lines: [`Approved ${name} and merged it (${method}) as ${merged.sha}.`] };
    } catch (error) {
      if (connection === started) await withdraw([task]);
      if (!(error instanceof GitHubError)) throw error;
      if (error.status === 401) rejectConnection(started);
      return refused(error.message);
    }
  }

  /**
   * Registers `github.merge` only while the setting `merge` is on: the action
   * `Approve and merge via API` runs this command and is offered only while it exists.
   */
  function offerMerge() {
    if (!settings().merge) {
      fctry.commands.unregister("github.merge");
      return;
    }
    fctry.commands.register({
      name: "github.merge",
      description:
        "Approve the pull request of a Maintain task and merge it on GitHub. Refused while it has merge conflicts or its CI is failing or still running.",
      input: z.strictObject({ id: z.string() }),
      human: true,
      handler: ({ id }) => merge(id),
    });
  }

  /**
   * Syncs one project; a GitHub failure other than a rejected token stays with this project.
   * @param {string} token
   * @param {string | undefined} login
   * @param {Project} project
   */
  async function syncProject(token, login, project) {
    const repo = await repoOf(project.repoPath);
    /** @type {ProjectSync} */
    const outcome = {
      project: project.id,
      repo: repo === null ? null : `${repo.owner}/${repo.name}`,
      created: [],
      updated: 0,
      error: null,
    };
    const base = repo === null ? undefined : `/repos/${repo.owner}/${repo.name}`;
    try {
      // A missing or changed origin does not invalidate an explicit github.com PR URL.
      const pulls =
        base === undefined ? [] : await getAll(token, `${base}/pulls?state=open&per_page=100`);
      /** @type {{ pull: any, kind: "maintain" | "review" }[]} */
      const fresh = [];
      for (const pull of pulls) {
        if (fctry.kv.get(prKey(project.id, pull.number)) !== undefined) continue;
        const kind = kindOf(pull, login);
        if (kind !== null) fresh.push({ pull, kind });
      }
      if (repo !== null && fresh.length > 0) {
        const created = /** @type {{ id: string, existed: boolean }[]} */ (
          await fctry.call("task.import", {
            project: project.id,
            tasks: fresh.map(({ pull, kind }) => newTask(repo, pull, kind)),
          })
        );
        fresh.forEach(({ pull, kind }, index) => {
          const entry = created[index];
          if (entry === undefined) return;
          const { id, existed } = entry;
          fctry.kv.set(prKey(project.id, pull.number), { task: id, kind });
          if (!existed) outcome.created.push({ id, kind, number: pull.number, title: pull.title });
        });
      }
      const followed = await refresh(
        token,
        base,
        project,
        new Set(pulls.map((pull) => pull.number)),
      );
      outcome.updated = followed.updated;
      if (followed.errors.length > 0) outcome.error = followed.errors.join("; ");
    } catch (error) {
      if (!(error instanceof GitHubError) || error.status === 401) throw error;
      outcome.error = error.message;
      await withdrawProjects([project.id]);
    }
    return outcome;
  }

  /** The sync in flight or the last one: syncs run one after the other. */
  let syncing = Promise.resolve();

  /**
   * Syncs `projects` one after the other, after any sync still running (the job and the sync of
   * one project would race on the `pr:` entries of a project).
   * @param {string} saved
   * @param {Project[]} projects
   * @returns {Promise<Sync>}
   */
  function syncProjects(saved, projects) {
    const next = syncing.then(() => {
      if (saved !== token()) throw new GitHubError("The GitHub connection changed. Sync again.", 0);
      return readProjects(saved, projects);
    });
    syncing = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * @param {string} saved
   * @param {Project[]} projects
   * @returns {Promise<Sync>}
   */
  async function readProjects(saved, projects) {
    const started = connection;
    /** @type {Sync} */
    const result = { at: new Date().toISOString(), projects: [], error: null };
    try {
      for (const project of projects) {
        const login = /** @type {string | undefined} */ (fctry.kv.get("login"));
        result.projects.push(await syncProject(saved, login, project));
      }
    } catch (error) {
      // A malformed response can also abort the sync. Revoke stale evidence before propagating it.
      await withdrawProjects(
        projects
          .map((project) => project.id)
          .filter((id) => !result.projects.some((entry) => entry.project === id)),
      );
      if (!(error instanceof GitHubError)) throw error;
      if (error.status === 401) rejectConnection(started);
      result.error = error.message;
    }
    return result;
  }

  /**
   * Emits `github.synced` with each project where the sync created tasks, changed a pull
   * request's state or failed differently from the last sync, for `projectId` when it covered
   * that project alone; nothing when nothing of that happened. A failure that lasts is told
   * once (`announced` keeps the last error per project, `*` for the whole sync). The sync is
   * stored before; an emit that fails is only logged.
   * @param {Sync} result
   * @param {string} [projectId]
   */
  function announce(result, projectId) {
    const told = /** @type {Record<string, string>} */ (fctry.kv.get("announced") ?? {});
    const now = new Map(Object.entries(told));
    /**
     * Notes `error` as the last one of `key`; true when it is a new one.
     * @param {string} key
     * @param {string | null} error
     */
    const isNew = (key, error) => {
      if (error === null) now.delete(key);
      else now.set(key, error);
      return error !== null && told[key] !== error;
    };
    // `isNew` comes first so every project's error is noted, also where nothing else is told.
    const projects = result.projects.filter(
      (entry) => isNew(entry.project, entry.error) || entry.created.length > 0 || entry.updated > 0,
    );
    const failed = isNew(projectId === undefined ? "*" : `*${projectId}`, result.error);
    fctry.kv.set("announced", Object.fromEntries(now));
    if (projects.length === 0 && !failed) return;
    try {
      fctry.emit(
        "synced",
        {
          projects: projects.map((entry) => ({
            project: entry.project,
            repo: entry.repo,
            created: entry.created.length,
            updated: entry.updated,
            error: entry.error,
          })),
          error: result.error,
        },
        projectId === undefined ? {} : { projectId },
      );
    } catch (error) {
      fctry.log("github.synced was not emitted", error);
    }
  }

  /**
   * The job `sync`: reads every project and keeps the outcome as `lastSync`, a run that failed
   * on the way too. A failure makes the job fail, so fctry shows it as the job's last error and
   * reports each new one once.
   */
  async function runSync() {
    const saved = token();
    if (saved === undefined) return;
    let result;
    try {
      const projects = /** @type {Project[]} */ (await fctry.call("project.list", {}));
      result = await syncProjects(saved, projects);
    } catch (error) {
      /** @type {Sync} */
      const failed = {
        at: new Date().toISOString(),
        projects: [],
        error: error instanceof Error ? error.message : String(error),
      };
      fctry.kv.set("lastSync", failed);
      announce(failed);
      throw error;
    }
    fctry.kv.set("lastSync", result);
    announce(result);
    const failures = failuresOf(result);
    if (failures !== "") throw new Error(`GitHub sync failed: ${failures.split("\n")[0] ?? ""}`);
  }

  /** (Re)registers the job: every `intervalMinutes` while a token is saved, else only on request. */
  function schedule() {
    const minutes = token() === undefined ? 0 : settings().intervalMinutes;
    fctry.jobs.register("sync", { everyMinutes: minutes }, runSync);
  }

  /**
   * Runs the sync of every project now (or joins the one in flight), or syncs one project, and
   * answers its outcome.
   * @param {string | undefined} projectId
   */
  async function sync(projectId) {
    const saved = token();
    if (saved === undefined) {
      return syncAnswer({ at: new Date().toISOString(), projects: [], error: NOT_CONNECTED });
    }
    if (projectId === undefined) {
      await fctry.jobs.run("sync");
      // The job keeps every run as lastSync, one that failed on the way too.
      return syncAnswer(
        lastSync() ?? {
          at: new Date().toISOString(),
          projects: [],
          error: "The sync did not run.",
        },
      );
    }
    const project = /** @type {Project} */ (await fctry.call("project.get", { id: projectId }));
    /** @type {Sync} */
    let result;
    try {
      result = await syncProjects(saved, [project]);
    } catch (error) {
      // A failure that is not GitHub's answers like one: the board shows it, plugins hear it.
      result = {
        at: new Date().toISOString(),
        projects: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
    announce(result, projectId);
    return syncAnswer(result);
  }

  fctry.settings.onChange(({ projectId, keys }) => {
    if (projectId !== null && keys.includes(ALERTS_OPT_IN)) {
      grants.set(projectId, (grants.get(projectId) ?? 0) + 1);
      accessChanged(projectId);
    }
    schedule();
    offerMerge();
  });

  fctry.commands.register({
    name: "github.status",
    description:
      "Show the GitHub connector: whether a token is saved, the account, the settings, each project's repository and whether its Dependabot alerts may be read, and the last sync.",
    input: z.strictObject({}),
    mcp: true,
    handler: () => status(),
  });
  fctry.commands.register({
    name: "github.connect",
    description:
      "Save a GitHub personal access token after checking it with GitHub, as a plugin secret. The token is never returned.",
    input: z.strictObject({ token: z.string().trim().min(1) }),
    human: true,
    async handler({ token: candidate }) {
      let user;
      try {
        user = await (await request(candidate, "/user")).json();
      } catch (error) {
        if (!(error instanceof GitHubError)) throw error;
        return { ...(await status()), error: error.message };
      }
      connection += 1;
      fctry.secrets.set("token", candidate);
      fctry.kv.set("login", user.login);
      fctry.kv.set("connectionId", randomUUID());
      accessChanged(null);
      schedule();
      return { ...(await status()), error: null };
    },
  });
  fctry.commands.register({
    name: "github.disconnect",
    description:
      "Delete the saved GitHub token. Tasks already brought in stay; their pull requests no longer count as mergeable.",
    input: z.strictObject({}),
    human: true,
    async handler() {
      connection += 1;
      fctry.secrets.delete("token");
      fctry.kv.delete("login");
      fctry.kv.delete("connectionId");
      accessChanged(null);
      schedule();
      // Nothing keeps the pull requests current any more; a sync in flight finishes first.
      await syncing;
      const projects = /** @type {Project[]} */ (await fctry.call("project.list", {}));
      await withdrawProjects(projects.map((project) => project.id));
      return status();
    },
  });
  fctry.commands.register({
    name: "github.sync",
    description:
      "Read GitHub now: create Review tasks for pull requests that wait for your review and Maintain tasks for Dependabot pull requests, and update the CI and merge state of the Maintain, Build and Fix tasks. Returns the new tasks per project.",
    input: z.strictObject({
      project: z
        .string()
        .optional()
        .describe("The project id, like aletha, to sync alone; without it every project"),
    }),
    mcp: true,
    handler: ({ project }) => sync(project),
  });
  fctry.commands.register({
    name: "github.dependabot-alerts",
    description:
      "For the GitHub Security plugin only: read the Dependabot alerts of a project opted in under the GitHub connector (all of them, or one by number) and its open dependency update pull requests, bound to the repository id and default branch head. Read only.",
    input: z.strictObject({
      project: z.string().min(1).max(200).describe("The project id, like aletha"),
      number: z
        .number()
        .int()
        .positive()
        .max(Number.MAX_SAFE_INTEGER)
        .optional()
        .describe("One alert number; without it every alert of every state"),
    }),
    handler({ project, number }, { actor }) {
      if (actor !== ALERTS_CALLER) {
        throw fctry.error(
          "invalid_input",
          "github.dependabot-alerts answers the GitHub Security plugin only.",
        );
      }
      return dependabotAlerts(project, number);
    },
  });
  fctry.commands.register({
    name: "github.refresh",
    description:
      "Read the pull request of a Maintain, Build or Fix task from GitHub now and update its state, CI steps, merge conflicts and staleness.",
    input: z.strictObject({ id: z.string().describe("The task id, like M-3") }),
    mcp: true,
    handler: ({ id }) => refreshTask(id),
  });

  // Opening a task's page reads its pull request at once; a refusal (no pull request) is quiet.
  fctry.onSignal("task.opened", async ({ taskId }) => {
    if (taskId !== null && token() !== undefined) await refreshTask(taskId);
  });
  // Opening a board syncs when the last sync is a while ago. The sync may take longer than a
  // signal listener should; it runs as the job, whose failures are the job's last error.
  fctry.onSignal("board.opened", ({ process }) => {
    if (token() === undefined || settings().intervalMinutes === 0) return;
    if (process === null || !SYNCED_BOARDS.has(process)) return;
    const last = lastSync();
    if (last !== undefined && Date.now() - Date.parse(last.at) < BOARD_SYNC_AFTER_MS) return;
    // It rejects only when the plugin was unloaded meanwhile.
    fctry.jobs.run("sync").catch(() => undefined);
  });

  offerMerge();
  schedule();
}
