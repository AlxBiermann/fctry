// @ts-check
/**
 * The GitHub connector. Runs inside the fctry daemon. With a personal access token it reads the
 * open pull requests of every project whose `origin` is a github.com repository and creates
 *   - a Review task for each pull request that waits for the token owner's review,
 *   - a Maintain task for each Dependabot pull request, and keeps its CI steps, merge conflicts,
 *     staleness and merge state current.
 * It only reads from GitHub, unless the setting `merge` is on: then a human can approve and
 * merge the pull request of a Maintain task. The token is a plugin secret; what comes in, how
 * often and how to merge are declared settings; the sync is the scheduled job `sync`.
 */
/** @import { PluginServerApi, Task, TaskDetail, Project } from "@fctry/plugin-sdk" */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

const API = "https://api.github.com";
const DEPENDABOT = "dependabot[bot]";
const REQUEST_TIMEOUT_MS = 20_000;
const NOT_CONNECTED = "No token is saved. Add a personal access token on the GitHub page.";

/** Dependabot's branch segment for an ecosystem, where fctry names it differently. */
const ECOSYSTEMS = /** @type {Record<string, string>} */ ({ npm_and_yarn: "npm" });

/**
 * The declared settings (`settings` in fctry-plugin.json).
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
const WORST_FIRST = ["failing", "pending", "passing"];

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
    /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(
      url.trim(),
    );
  return match?.[1] === undefined || match[2] === undefined
    ? null
    : { owner: match[1], name: match[2] };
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
    const link = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1];
    next = link?.startsWith(`${API}/`) === true ? link.slice(API.length) : null;
  }
  return items;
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
 * its CI steps with the page of each run, their sum, whether it has merge conflicts, and how
 * many commits its base is ahead (above 0 it is stale).
 * @param {string} token
 * @param {string} base
 * @param {any} pull
 */
async function healthOf(token, base, pull) {
  /** @param {string} path */
  const get = async (path) => (await request(token, path)).json();
  const sha = pull.head.sha;
  const runs = await get(`${base}/commits/${sha}/check-runs?per_page=100`);
  const combined = await get(`${base}/commits/${sha}/status?per_page=100`);
  const baseRef = pull.base.ref.split("/").map(encodeURIComponent).join("/");
  const compared = await get(`${base}/compare/${baseRef}...${sha}`);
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
  for (const check of runs.check_runs) {
    if (check.conclusion === "skipped") continue;
    add(
      check.name,
      check.status !== "completed"
        ? "pending"
        : FAILED.has(check.conclusion)
          ? "failing"
          : "passing",
      check.html_url,
    );
  }
  for (const status of combined.statuses) {
    add(
      status.context,
      status.state === "success" ? "passing" : status.state === "pending" ? "pending" : "failing",
      status.target_url,
    );
  }
  const checks = [...steps.values()];
  return {
    ci: WORST_FIRST.find((state) => checks.some((check) => check.state === state)) ?? "unknown",
    checks,
    // `mergeable` is null while GitHub still works it out; the next sync has the answer.
    conflicts: pull.mergeable === false,
    behind: compared.behind_by,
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
  const token = () => fctry.secrets.get("token");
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
      });
    }
    return {
      connected: token() !== undefined,
      login: /** @type {string | undefined} */ (fctry.kv.get("login")) ?? null,
      settings: settings(),
      projects,
      lastSync: lastSync() ?? null,
    };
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
   * Brings the tasks of a project's tracked pull requests up to date. A tracked pull request has
   * a `pr:<project>:<number>` entry, kept while it is open so a cancelled task is not created
   * again. Maintain tasks get the CI steps, merge conflicts and staleness; a pull request that
   * left the open list is reported as merged or closed, and its entry ends.
   * @param {string} token
   * @param {string} base
   * @param {Project} project
   * @param {Map<number, any>} open
   */
  async function refresh(token, base, project, open) {
    const prefix = prKey(project.id, "");
    const keys = fctry.kv.list(prefix);
    if (keys.length === 0) return;
    /** @type {Map<string, Pick<Task, "id" | "status" | "pr">>} */
    const tasks = new Map();
    const listed = /** @type {Task[]} */ (await fctry.call("task.list", { project: project.id }));
    for (const task of listed) tasks.set(task.id, task);
    for (const key of keys) {
      const { task: taskId, kind } = /** @type {{ task: string, kind: string }} */ (
        fctry.kv.get(key)
      );
      const number = Number(key.slice(prefix.length));
      const task = tasks.get(taskId);
      const live = task !== undefined && task.status !== "done" && task.status !== "cancelled";
      const pull = open.get(number);
      if (pull !== undefined) {
        if (task === undefined) fctry.kv.delete(key);
        if (task === undefined || !live || kind !== "maintain") continue;
        const single = await (await request(token, `${base}/pulls/${String(number)}`)).json();
        const health = await healthOf(token, base, single);
        const { ci, checks, conflicts, behind } = task.pr ?? {};
        const reported = JSON.stringify({ ci, checks, conflicts, behind });
        if (task.pr?.state === "open" && reported === JSON.stringify(health)) continue;
        await fctry.call("pr.set", {
          id: taskId,
          number,
          url: pull.html_url,
          state: "open",
          ...health,
        });
        continue;
      }
      fctry.kv.delete(key);
      if (!live) continue;
      const closed = await (await request(token, `${base}/pulls/${String(number)}`)).json();
      const state = closed.merged === true ? "merged" : "closed";
      if (kind === "maintain") {
        await fctry.call("pr.set", { id: taskId, number, url: closed.html_url, state });
      } else {
        await fctry.call("task.note", {
          id: taskId,
          text: `The pull request was ${state} on GitHub.`,
        });
      }
    }
  }

  /**
   * Approves the pull request of a Maintain task and merges it. Refused, with the reason, while
   * it has merge conflicts or its CI is failing or still running: without a branch protection
   * GitHub would merge it all the same.
   * @param {string} taskId
   */
  async function merge(taskId) {
    /** @param {string} message */
    const refused = (message) => ({ ok: false, message });
    const saved = token();
    if (saved === undefined) return refused(NOT_CONNECTED);
    const task = /** @type {TaskDetail} */ (await fctry.call("task.get", { id: taskId }));
    if (task.process_id !== "core/maintain") return refused(`${taskId} is not a Maintain task.`);
    const repo = await repoOf(task.project.repoPath);
    const input = /** @type {{ pr?: { number?: number } } | null} */ (task.input);
    const number = task.pr?.number ?? input?.pr?.number;
    if (repo === null || number === undefined) {
      return refused(`${taskId} has no pull request in a github.com repository.`);
    }
    const name = `#${String(number)}`;
    const path = `/repos/${repo.owner}/${repo.name}/pulls/${String(number)}`;
    try {
      const pull = await (await request(saved, path)).json();
      if (pull.merged === true) return { ok: true, lines: [`${name} is already merged.`] };
      if (pull.state !== "open") return refused(`${name} is closed on GitHub.`);
      if (pull.draft === true) return refused(`${name} is a draft.`);
      if (pull.mergeable === null) {
        return refused(
          `GitHub is still working out whether ${name} can be merged. Try again in a moment.`,
        );
      }
      if (pull.mergeable === false) {
        return refused(`${name} has merge conflicts with ${pull.base.ref}. Rebase it first.`);
      }
      const health = await healthOf(saved, `/repos/${repo.owner}/${repo.name}`, pull);
      if (health.ci === "failing" || health.ci === "pending") {
        const steps = health.checks
          .filter((check) => check.state === health.ci)
          .map((check) => check.name)
          .join(", ");
        return refused(
          health.ci === "failing"
            ? `CI of ${name} is failing: ${steps}.`
            : `CI of ${name} is still running: ${steps}. Merge when it has finished.`,
        );
      }
      // Both name the commit that was checked: a push in between refuses the merge.
      const sha = pull.head.sha;
      const method = settings().mergeMethod;
      await request(saved, `${path}/reviews`, {
        method: "POST",
        body: { event: "APPROVE", commit_id: sha },
      });
      const merged = await (
        await request(saved, `${path}/merge`, {
          method: "PUT",
          body: { merge_method: method, sha },
        })
      ).json();
      return { ok: true, lines: [`Approved ${name} and merged it (${method}) as ${merged.sha}.`] };
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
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
      error: null,
    };
    if (repo === null) return outcome;
    const base = `/repos/${repo.owner}/${repo.name}`;
    try {
      const pulls = await getAll(token, `${base}/pulls?state=open&per_page=100`);
      /** @type {{ pull: any, kind: "maintain" | "review" }[]} */
      const fresh = [];
      for (const pull of pulls) {
        if (fctry.kv.get(prKey(project.id, pull.number)) !== undefined) continue;
        const kind = kindOf(pull, login);
        if (kind !== null) fresh.push({ pull, kind });
      }
      if (fresh.length > 0) {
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
      await refresh(token, base, project, new Map(pulls.map((pull) => [pull.number, pull])));
    } catch (error) {
      if (!(error instanceof GitHubError) || error.status === 401) throw error;
      outcome.error = error.message;
    }
    return outcome;
  }

  /**
   * The job `sync`: reads every project and keeps the outcome as `lastSync`. A failure makes the
   * job fail, so fctry shows it as the job's last error and reports each new one once.
   */
  async function runSync() {
    /** @type {Sync} */
    const result = { at: new Date().toISOString(), projects: [], error: null };
    const saved = token();
    if (saved === undefined) return;
    try {
      for (const project of /** @type {Project[]} */ (await fctry.call("project.list", {}))) {
        const login = /** @type {string | undefined} */ (fctry.kv.get("login"));
        result.projects.push(await syncProject(saved, login, project));
      }
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      result.error = error.message;
    }
    fctry.kv.set("lastSync", result);
    const failures = failuresOf(result);
    if (failures !== "") throw new Error(`GitHub sync failed: ${failures.split("\n")[0] ?? ""}`);
  }

  /** (Re)registers the job: every `intervalMinutes` while a token is saved, else only on request. */
  function schedule() {
    const minutes = token() === undefined ? 0 : settings().intervalMinutes;
    fctry.jobs.register("sync", { everyMinutes: minutes }, runSync);
  }

  /** Runs the sync now (or joins the one in flight) and answers its outcome. */
  async function sync() {
    if (token() === undefined) {
      return { at: new Date().toISOString(), projects: [], error: NOT_CONNECTED };
    }
    await fctry.jobs.run("sync");
    return lastSync();
  }

  fctry.settings.onChange(() => {
    schedule();
    offerMerge();
  });

  fctry.commands.register({
    name: "github.status",
    description:
      "Show the GitHub connector: whether a token is saved, the account, the settings, each project's repository and the last sync.",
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
      fctry.secrets.set("token", candidate);
      fctry.kv.set("login", user.login);
      schedule();
      return { ...(await status()), error: null };
    },
  });
  fctry.commands.register({
    name: "github.disconnect",
    description: "Delete the saved GitHub token. Tasks already brought in stay.",
    input: z.strictObject({}),
    human: true,
    handler() {
      fctry.secrets.delete("token");
      fctry.kv.delete("login");
      schedule();
      return status();
    },
  });
  fctry.commands.register({
    name: "github.configure",
    description:
      "Choose what the GitHub connector brings in (reviews, dependabot), the minutes between automatic syncs (0 turns them off), and whether a human may approve and merge Maintain pull requests from fctry (merge, with mergeMethod squash, merge or rebase).",
    input: z.strictObject({
      reviews: z.boolean().optional(),
      dependabot: z.boolean().optional(),
      intervalMinutes: z.int().min(0).max(1440).optional(),
      merge: z.boolean().optional(),
      mergeMethod: z.enum(["squash", "merge", "rebase"]).optional(),
    }),
    human: true,
    handler(input) {
      // Declared settings: the plugin page shows the same values; `onChange` reschedules.
      /** @type {Record<string, boolean | number | string>} */
      const values = {};
      for (const [key, value] of Object.entries(input))
        if (value !== undefined) values[key] = value;
      fctry.settings.set(values);
      return status();
    },
  });
  fctry.commands.register({
    name: "github.sync",
    description:
      "Read GitHub now: create Review tasks for pull requests that wait for your review and Maintain tasks for Dependabot pull requests, and update the CI and merge state of the Maintain tasks. Returns the new tasks per project.",
    input: z.strictObject({}),
    mcp: true,
    handler: () => sync(),
  });

  offerMerge();
  schedule();
}
