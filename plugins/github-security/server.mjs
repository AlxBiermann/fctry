// @ts-check
/** @import { PluginServerApi, Project, TaskDetail } from '@fctry/plugin-sdk' */
/** @import { Alert, Snapshot } from './evidence.mjs' */
/** @import { Checked, Row } from './work.mjs' */
import { assess } from "./evidence.mjs";
import { assignment, decisions, fingerprint, instructions, remember, taskPath } from "./work.mjs";

/** @typedef {{id:string,repo:string|null,dependabotAlerts:boolean}} Mapping */
/** @typedef {{connected:boolean,connectionId:string|null,capabilities?:{dependabotAlerts:number},projects:Mapping[]}} Connector */
/** @typedef {{project:Project,key:string,repo:string|null,enabled:boolean,connection:string|null}} Access */
/** @typedef {{state:string,attemptedAt:string|null,syncedAt:string|null,retryAt:string|null,message:string|null}} Coverage */
/** @typedef {Coverage & {key:string}} Attempt */
/** @typedef {{ok:false,code:string,message:string,retryAt:string|null}} Failure */
/** @typedef {{project:string,number:number,approach:'bump'|'plan'|'link',token:string,pull?:number|undefined}} Confirmation */

const severity = ["critical", "high", "medium", "low"];
const scopes = ["runtime", "development", "unknown"];
/** @param {Row} a @param {Row} b */
function order(a, b) {
  return (
    severity.indexOf(a.severity) - severity.indexOf(b.severity) ||
    scopes.indexOf(a.scope) - scopes.indexOf(b.scope) ||
    a.createdAt.localeCompare(b.createdAt) ||
    a.project.localeCompare(b.project) ||
    a.number - b.number
  );
}

/** @typedef {Omit<Row, "covers"> & {covers:string[]}} Occurrence */
/** @typedef {{ghsa:string,cve:string|null,occurrences:Occurrence[]}} Vulnerability */

/**
 * Group only authorized, in-scope evidence. One snapshot may predate the CVE assignment.
 * The underlying repository and number still identify the exact change to recheck.
 * @param {{row:Row,group:Alert[]}[]} changes
 */
function vulnerabilitiesOf(changes) {
  /** @type {Map<string,string>} */
  const aliases = new Map();
  for (const { row } of changes) if (row.cve) aliases.set(row.ghsa, row.cve);
  /** @param {Alert} item */
  const idOf = (item) => item.cve ?? aliases.get(item.ghsa) ?? item.ghsa;
  /** @type {Map<string,Vulnerability>} */
  const vulnerabilities = new Map();
  const seen = new Set();
  for (const { row, group } of changes.sort((a, b) => order(a.row, b.row))) {
    const id = idOf(row);
    const cve = row.cve ?? aliases.get(row.ghsa) ?? null;
    // Do not collapse distinct ranges, scopes, states or remediation decisions at one location.
    const location = JSON.stringify([
      id,
      row.ghsa,
      row.project,
      row.repoId,
      row.ecosystem,
      row.package,
      row.manifest,
      row.scope,
      row.relationship,
      row.range,
      row.patched,
      row.state,
      row.token,
    ]);
    if (seen.has(location)) continue;
    seen.add(location);
    let issue = vulnerabilities.get(id);
    if (!issue) {
      issue = { ghsa: row.ghsa, cve, occurrences: [] };
      vulnerabilities.set(id, issue);
    }
    issue.occurrences.push({ ...row, cve, covers: [...new Set(group.map(idOf))] });
  }
  return [...vulnerabilities.values()];
}

/** @param {string} message */
const refused = (message) => ({ ok: false, message, href: null });
const stale =
  "This vulnerability, its repository or the linked work changed. Review the current recommendation and confirm again.";

/** @param {PluginServerApi} api */
export default function register(api) {
  const { z, kv } = api;
  const stopped = new AbortController();
  api.onUnload(() => stopped.abort());

  // No load-order dependency. Even a cached read requires a current grant for this exact
  // checkout and connector session. Neither the credential nor a hash of it comes here.
  /** @param {string|undefined} projectId */
  async function access(projectId) {
    /** @type {Connector|undefined} */
    let status;
    try {
      status = /** @type {Connector} */ (await api.call("github.status", {}));
    } catch (error) {
      if (/** @type {{code?:string}} */ (error).code !== "not_found") throw error;
    }
    const connector = !status
      ? "missing"
      : status.capabilities?.dependabotAlerts !== 1
        ? "outdated"
        : !status.connected || !status.connectionId
          ? "disconnected"
          : "ready";
    const projects = /** @type {Project[]} */ (await api.call("project.list", {}));
    const mappings = new Map(status?.projects?.map((mapping) => [mapping.id, mapping]));
    const connection = status?.connectionId ?? null;
    const entries = projects
      .filter((p) => projectId === undefined || p.id === projectId)
      .map((project) => {
        const mapping = mappings.get(project.id);
        const repo = mapping?.repo ?? null;
        const enabled = connector === "ready" && !!repo && mapping?.dependabotAlerts === true;
        const key = fingerprint([
          connection,
          project.id,
          project.createdAt,
          project.repoPath,
          project.defaultBranch,
          repo,
          enabled,
        ]);
        return { project, repo, connection, enabled, key };
      });
    return { connector, entries };
  }

  /** @param {Access} entry @returns {Coverage} */
  function coverage(entry) {
    const id = entry.project.id;
    const blank = { attemptedAt: null, syncedAt: null, retryAt: null, message: null };
    if (!entry.enabled) return { ...blank, state: entry.repo ? "disabled" : "unmapped" };
    const attempt = /** @type {Attempt|undefined} */ (kv.get(`attempt:${id}`));
    if (!attempt || attempt.key !== entry.key) return { ...blank, state: "never" };
    const { state, attemptedAt, syncedAt, retryAt, message } = attempt;
    return { state, attemptedAt, syncedAt, retryAt, message };
  }

  /** @param {Access} entry */
  function snapshot(entry) {
    if (coverage(entry).state !== "ready") return;
    const data = /** @type {Checked|undefined} */ (kv.get(`snapshot:${entry.project.id}`));
    if (data && data.repo === entry.repo && data.connectionId === entry.connection) return data;
  }

  /** @param {string} id */
  function clear(id) {
    kv.delete(`snapshot:${id}`);
    kv.delete(`attempt:${id}`);
  }

  /** @param {Access} entry @param {AbortSignal} signal @param {number} [confirm] */
  async function refresh(entry, signal, confirm) {
    const { project, key, repo, connection } = entry;
    const id = project.id;
    if (!entry.enabled) return;
    const last = coverage(entry);
    const retry = /** @type {{connection:string,at:string}|undefined} */ (kv.get("rate-limit"));
    if (retry && retry.connection === connection && Date.parse(retry.at) > Date.now()) {
      kv.set(`attempt:${id}`, {
        ...last,
        key,
        state: "rate_limit",
        retryAt: retry.at,
        message: "GitHub rate limit reached. Retry after the reset.",
      });
      return;
    }
    signal.throwIfAborted();
    const attemptedAt = new Date().toISOString();
    // If the process stops mid-read, the last complete snapshot remains intact but cannot
    // authorize a preparation. Only publish after every page and the evidence are complete.
    const pending = {
      key,
      attemptedAt,
      syncedAt: last.syncedAt,
      state: "incomplete",
      retryAt: null,
      message: "Last sync incomplete. Sync again to verify coverage.",
    };
    kv.set(`attempt:${id}`, pending);
    /** @param {number} [number] */
    const read = async (number) => {
      const result = /** @type {(Snapshot & {ok:true})|Failure} */ (
        await api.call("github.dependabot-alerts", {
          project: id,
          ...(number === undefined ? {} : { number }),
        })
      );
      signal.throwIfAborted();
      if (coverage(entry).attemptedAt !== attemptedAt) return;
      if (!result.ok) {
        if (
          result.code === "denied" ||
          result.code === "disconnected" ||
          result.code === "disabled" ||
          result.code === "unmapped"
        )
          kv.delete(`snapshot:${id}`);
        if (result.code === "rate_limit" && result.retryAt)
          kv.set("rate-limit", { connection, at: result.retryAt });
        kv.set(`attempt:${id}`, {
          ...pending,
          state: result.code === "disconnected" ? "incomplete" : result.code,
          message: result.message,
          retryAt: result.retryAt,
        });
        return;
      }
      if (result.repo === repo && result.connectionId === connection) return result;
    };
    try {
      const fresh = await read();
      if (!fresh) return;
      const prior = /** @type {Checked|undefined} */ (kv.get(`snapshot:${id}`));
      const listed = new Map(fresh.alerts.map((a) => [a.number, a]));
      /** @type {Set<number>} */
      const recheck = new Set();
      if (prior?.repoId === fresh.repoId && prior.connectionId === connection) {
        // Omission from a page never implies a fix.
        for (const { number } of prior.alerts) if (!listed.has(number)) recheck.add(number);
      }
      if (confirm !== undefined && listed.has(confirm)) recheck.add(confirm);
      for (const number of recheck) {
        const detail = await read(number);
        const actual = detail?.alerts[0];
        const fromList = listed.get(number);
        if (
          !detail ||
          actual?.number !== number ||
          detail.repoId !== fresh.repoId ||
          detail.revision !== fresh.revision ||
          detail.defaultBranch !== fresh.defaultBranch ||
          (fromList && fingerprint(actual) !== fingerprint(fromList))
        )
          return;
        if (!fromList) fresh.alerts.push(actual);
        // The individual read is newer. A PR can appear, change or disappear without
        // moving the default branch. Replace only this dependency's candidate set.
        if (actual.state === "open") {
          fresh.pulls = fresh.pulls.filter(
            (p) => p.package !== actual.package || p.ecosystem !== actual.ecosystem,
          );
          fresh.pulls.push(...detail.pulls);
        }
      }
      if (fresh.alerts.length !== listed.size) fresh.alerts.sort((a, b) => a.number - b.number);
      const assessments = await assess(project, fresh);
      signal.throwIfAborted();
      // An access change during assessment clears the pending marker. Do not revive it.
      if (coverage(entry).attemptedAt !== attemptedAt) return;
      const checked = {
        ...fresh,
        assessments: Object.fromEntries(assessments),
        checkedAt: attemptedAt,
      };
      kv.set(`snapshot:${id}`, checked);
      kv.set(`attempt:${id}`, {
        ...pending,
        state: "ready",
        syncedAt: new Date().toISOString(),
        message: null,
      });
    } catch (error) {
      if (/** @type {{code?:string}} */ (error).code === "not_found") clear(id);
      else throw error;
    }
  }

  // Project snapshots and the prepare/recheck/create cycle share the same lock. Other
  // projects remain usable, and simultaneous syncs for one project share their read.
  /** @type {Map<string,Promise<void>>} */
  const pending = new Map();
  /** @type {Map<string,Promise<void>>} */
  const syncing = new Map();
  /** @template T @param {string} id @param {()=>Promise<T>} run */
  function exclusive(id, run) {
    const next = (pending.get(id) ?? Promise.resolve()).then(run);
    const done = next.then(
      () => undefined,
      () => undefined,
    );
    pending.set(id, done);
    return next.finally(() => {
      if (pending.get(id) === done) pending.delete(id);
    });
  }
  /** @param {string|undefined} project @param {AbortSignal} signal */
  async function sync(project, signal) {
    const { entries } = await access(project);
    for (const entry of entries) {
      signal.throwIfAborted();
      if (!entry.enabled) continue;
      const id = entry.project.id;
      let run = syncing.get(id);
      if (!run) {
        run = exclusive(id, () => refresh(entry, signal)).finally(() => syncing.delete(id));
        syncing.set(id, run);
      }
      await run;
    }
    signal.throwIfAborted();
    api.emit("changed");
  }

  /** @param {{project?:string|undefined,task?:string|undefined}} input */
  async function list({ project, task }) {
    if (task) {
      const detail = /** @type {TaskDetail} */ (await api.call("task.get", { id: task }));
      project = detail.project_id;
    }
    const { connector, entries } = await access(project);
    const scoped = [];
    const projects = [];
    for (const entry of entries) {
      const { id, name } = entry.project;
      const state = coverage(entry);
      projects.push({ id, name, repo: entry.repo, ...state });
      if (state.state !== "ready") continue;
      const data = snapshot(entry);
      if (!data) continue;
      const changes = await decisions(api, entry.project, data);
      // Access may have been withdrawn while reading task details.
      if (coverage(entry).attemptedAt !== state.attemptedAt) continue;
      for (const change of changes) {
        const { row } = change;
        if (
          !task ||
          row.work?.id === task ||
          row.previous.some((w) => w.id === task) ||
          row.candidates.some((w) => w.id === task)
        )
          scoped.push(change);
      }
    }
    return { connector, projects, vulnerabilities: vulnerabilitiesOf(scoped) };
  }

  /** @param {Confirmation} input */
  async function prepare({ project, number, token, approach, pull }) {
    const entry = (await access(project)).entries[0];
    if (!entry?.enabled || coverage(entry).state !== "ready")
      return refused("Sync this project with the GitHub connector before preparing work.");
    await refresh(entry, stopped.signal, number);
    const data = snapshot(entry);
    if (!data)
      return refused(
        "The vulnerability could not be verified. Check project access and sync again.",
      );
    const change = (await decisions(api, entry.project, data)).find((x) => x.row.number === number);
    if (!change || change.row.state !== "open") return refused(stale);
    const { row, source, externalId, confirmation, linkKey, signature } = change;
    if ((await access(project)).entries[0]?.key !== entry.key || coverage(entry).state !== "ready")
      return refused(stale);
    if (
      confirmation === token &&
      row.action === "existing" &&
      row.work?.id &&
      approach === change.acceptedApproach
    )
      return { ok: true, href: row.work.href, message: `Open ${row.work.id}.` };
    if (row.token !== token) return refused(stale);
    if (approach === "link") {
      const candidate = row.candidates.find((w) => w.pr?.number === pull);
      if (!pull || !row.canPrepare || !candidate) return refused(stale);
      remember(api, linkKey, { number: pull, signature: signature(pull) });
      return { ok: true, href: candidate.href, message: `Linked pull request #${pull}.` };
    }
    const bump = approach === "bump";
    if (
      pull !== undefined ||
      (bump ? !row.canPrepare || row.approach !== "bump" || row.action === "confirm" : !row.canPlan)
    )
      return refused(stale);
    const input = assignment(row, source, externalId, bump, change.group, change.requirements);
    const created = /** @type {{id:string,existed:boolean}} */ (
      await api.call("task.create", input)
    );
    return {
      ok: true,
      href: taskPath(input.process, created.id, project),
      message: `Open ${created.id} to start an agent.`,
    };
  }

  const project = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  api.commands.register({
    name: "github-security.list",
    human: true,
    description:
      "Show dependency vulnerabilities by CVE or GHSA with affected projects, fixes and current work.",
    input: z.strictObject({
      project: project.optional(),
      task: z
        .string()
        .regex(/^[A-Z]{1,3}-[1-9]\d*$/)
        .optional(),
    }),
    handler: list,
  });
  api.commands.register({
    name: "github-security.sync",
    human: true,
    description: "Refresh dependency vulnerabilities from GitHub without creating tasks.",
    input: z.strictObject({ project: project.optional() }),
    async handler(input) {
      await sync(input.project, stopped.signal);
      return list(input);
    },
  });
  api.commands.register({
    name: "github-security.prepare",
    human: true,
    description: "Recheck a confirmed change and link its PR or prepare one Fix or Refine task.",
    input: z.strictObject({
      project,
      number: z.int().positive(),
      token: z.string().regex(/^[a-f0-9]{64}$/),
      approach: z.enum(["bump", "plan", "link"]),
      pull: z.int().positive().optional(),
    }),
    async handler(input) {
      const result = await exclusive(input.project, () => prepare(input));
      api.emit("changed");
      return result;
    },
  });
  api.brief.register(instructions);
  function schedule() {
    api.jobs.register(
      "sync",
      { everyMinutes: Number(api.settings.get().intervalMinutes) },
      ({ signal }) => sync(undefined, signal),
    );
  }
  api.settings.onChange(schedule);
  schedule();
  api.on("github.access_changed", (event) => {
    if (event.projectId) clear(event.projectId);
    else for (const key of kv.list("attempt:")) clear(key.slice("attempt:".length));
    api.emit("changed");
  });
  api.on("project.removed", (event) => {
    if (!event.projectId) return;
    clear(event.projectId);
    for (const key of kv.list(`links:${event.projectId}:`)) kv.delete(key);
    api.emit("changed");
  });
  // The graph is joined on demand, so a new Build child or PR immediately replaces the old link.
  api.on("github.synced", () => {
    api.emit("changed");
  });
}
