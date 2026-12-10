// @ts-check
/**
 * Sessions: which agent sessions ran through the factory and which did not. Runs inside the fctry
 * daemon. The scheduled job `scan` reads the metadata of local harness logs (readers.mjs), copies
 * what fctry knows about projects, tasks and its own sessions, and attributes every harness
 * session to a project and to the factory or not (store.mjs). The index is
 * `<home>/sessions/index.db`; nothing is sent anywhere.
 */
/** @import { PluginJobContext, PluginServerApi, Project, TaskDetail, FactoryEvent } from "@fctry/plugin-sdk" */
/** @import { Harness, Meta } from "./readers.mjs" */
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  DEFAULT_DIRS,
  HARNESSES,
  HARNESS_NAMES,
  LINE_FORMATS,
  NOT_READ,
  discover,
  emptyMeta,
  readLines,
  readOpencode,
  sessionOf,
} from "./readers.mjs";
import {
  attribute,
  counts,
  fileRow,
  forgetFiles,
  keepTasks,
  list,
  openIndex,
  prune,
  replaceProjects,
  saveFile,
  saveSession,
  saveSource,
  saveTask,
  sourceRow,
  stats,
  taskStamps,
} from "./store.mjs";

const DAY = 86_400_000;
/** The most a scan reads of one log; a longer one is read on by the next scan. */
const FILE_CAP_BYTES = 256 * 1024 * 1024;
/** The most a scan decompresses of one Codex `.zst` log. */
const ZSTD_CAP_BYTES = 1024 * 1024 * 1024;
/** How long one scan reads logs before it leaves the rest for the next one. */
const SCAN_BUDGET_MS = 300_000;
const LIST_LIMIT = 50;

/**
 * The declared settings (`settings` in fctry-plugin.json).
 * @typedef {object} SessionsSettings
 * @property {boolean} readClaude
 * @property {boolean} readCodex
 * @property {boolean} readOmp
 * @property {boolean} readOpencode
 * @property {string} claudeDirs
 * @property {string} codexDirs
 * @property {string} ompDirs
 * @property {string} opencodeDirs
 * @property {number} intervalMinutes
 * @property {number} keepDays
 */

/** The setting keys per harness. */
const KEYS =
  /** @type {Record<Harness, { read: keyof SessionsSettings, dirs: keyof SessionsSettings }>} */ ({
    claude: { read: "readClaude", dirs: "claudeDirs" },
    codex: { read: "readCodex", dirs: "codexDirs" },
    omp: { read: "readOmp", dirs: "ompDirs" },
    opencode: { read: "readOpencode", dirs: "opencodeDirs" },
  });

/**
 * What one scan did for one harness.
 * @typedef {object} HarnessScan
 * @property {string} harness
 * @property {boolean} enabled
 * @property {string[]} dirs  the directories that exist
 * @property {number} files  logs found within the kept days
 * @property {number} read  logs read in this scan (new or changed)
 * @property {number} sessions  sessions of this harness in the index
 * @property {string | null} error
 */

/**
 * @typedef {object} Scan
 * @property {string} at
 * @property {number} durationMs
 * @property {boolean} complete  false when the time budget ran out before every log was read
 * @property {number} pruned
 * @property {HarnessScan[]} harnesses
 * @property {string | null} factoryError
 */

/** The log directories of a harness: its defaults below the home and the extra ones, absolute. */
function dirsOf(/** @type {Harness} */ harness, /** @type {string} */ extra) {
  const dirs = DEFAULT_DIRS[harness].map((dir) => join(homedir(), dir));
  for (const dir of extra.split(/[,\n]/)) {
    const trimmed = dir.trim();
    if (trimmed === "") continue;
    const path = trimmed.startsWith("~/") ? join(homedir(), trimmed.slice(2)) : trimmed;
    if (isAbsolute(path) && !dirs.includes(path)) dirs.push(path);
  }
  return dirs;
}

/** @param {PluginServerApi} fctry */
export default function register(fctry) {
  const { z } = fctry;
  const db = openIndex(join(fctry.home, "sessions", "index.db"));
  fctry.onUnload(() => {
    db.close();
  });

  const settings = () =>
    /** @type {SessionsSettings} */ (/** @type {unknown} */ (fctry.settings.get()));

  /**
   * Reads the changed logs of one line-based harness into the index.
   * @param {"claude" | "codex" | "omp"} harness
   * @param {string[]} dirs
   * @param {number} cutoff
   * @param {number} deadline
   * @param {AbortSignal} signal
   * @param {HarnessScan} out
   */
  async function scanLines(harness, dirs, cutoff, deadline, signal, out) {
    const format = LINE_FORMATS[harness];
    /** @type {Set<string>} */
    const seen = new Set();
    let complete = true;
    for (const dir of dirs) {
      for (const file of await discover(dir, harness === "codex")) {
        seen.add(file);
        if (signal.aborted || Date.now() > deadline) {
          complete = false;
          continue;
        }
        let info;
        try {
          info = await stat(file);
        } catch {
          continue;
        }
        if (info.mtimeMs < cutoff) continue;
        out.files += 1;
        const known = fileRow(db, file);
        if (known !== undefined && known.mtime === info.mtimeMs && known.size === info.size) {
          continue;
        }
        const zstd = file.endsWith(".zst");
        // A log that shrank or was replaced, a compressed one or one whose state is gone: from the start.
        const resume =
          !zstd && known !== undefined && known.state !== null && info.size >= known.offset;
        /** @type {Meta} */
        const meta = resume ? JSON.parse(/** @type {string} */ (known.state)) : emptyMeta();
        if (!resume) {
          const fromPath = format.fromPath?.(file) ?? {};
          if (fromPath.id !== undefined) meta.id = fromPath.id;
          if (fromPath.parentId !== undefined) meta.parentId = fromPath.parentId;
        }
        const read = await readLines(
          file,
          {
            start: resume ? /** @type {FileRow} */ (known).offset : 0,
            capBytes: zstd ? ZSTD_CAP_BYTES : FILE_CAP_BYTES,
            zstd,
            signal,
          },
          format,
          meta,
        );
        out.read += 1;
        const session = sessionOf(meta);
        db.exec("BEGIN");
        try {
          if (session !== null) saveSession(db, file, harness, session);
          saveFile(db, {
            path: file,
            harness,
            // A log read up to the cap keeps an old stamp, so the next scan reads on.
            mtime: read.capped && !zstd ? -1 : info.mtimeMs,
            size: info.size,
            offset: read.offset,
            state: JSON.stringify(meta),
          });
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      }
    }
    forgetFiles(db, harness, seen);
    return complete;
  }

  /**
   * Reads the changed sessions of every OpenCode database.
   * @param {string[]} dirs
   * @param {number} cutoff
   * @param {HarnessScan} out
   */
  async function scanOpencode(dirs, cutoff, out) {
    for (const dir of dirs) {
      const file = join(dir, "opencode.db");
      let info;
      try {
        info = await stat(file);
      } catch {
        continue;
      }
      out.files += 1;
      let wal = "";
      try {
        const walInfo = await stat(`${file}-wal`);
        wal = `${String(walInfo.mtimeMs)}:${String(walInfo.size)}`;
      } catch {
        // No write-ahead log.
      }
      const stamp = `${String(info.mtimeMs)}:${String(info.size)}:${wal}`;
      const known = sourceRow(db, file);
      if (known?.stamp === stamp) continue;
      const since = Math.max(known?.watermark ?? 0, cutoff - 1);
      const read = readOpencode(file, since);
      out.read += 1;
      db.exec("BEGIN");
      try {
        for (const session of read.sessions)
          saveSession(db, `${file}#${session.id}`, "opencode", session);
        saveSource(db, file, stamp, read.updatedUntil);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
  }

  /**
   * Copies what fctry knows: projects, and each task changed since the last copy with its
   * sessions, whether it merged, whether it ever stopped for a human and how many reviews it got.
   */
  async function syncFactory() {
    const projects = /** @type {Project[]} */ (await fctry.call("project.list", {}));
    replaceProjects(db, projects);
    const stamps = taskStamps(db);
    /** @type {Set<string>} */
    const ids = new Set();
    for (const project of projects) {
      const tasks = /** @type {{ id: string, updated_at: string }[]} */ (
        await fctry.call("task.list", { project: project.id })
      );
      for (const summary of tasks) {
        ids.add(summary.id);
        if (stamps.get(summary.id) === summary.updated_at) continue;
        const task =
          /** @type {TaskDetail & { eventCount: number, sessions: { id: string, harness: string | null, cwd: string | null, startedAt: string, endedAt: string | null }[] }} */ (
            await fctry.call("task.get", { id: summary.id })
          );
        /** @type {FactoryEvent[]} */
        const events = [...task.events];
        let hasMore = task.eventCount > events.length;
        while (hasMore && events.length > 0) {
          const page = /** @type {{ events: FactoryEvent[], hasMore: boolean }} */ (
            await fctry.call("task.events", { id: task.id, before: events.at(-1)?.id })
          );
          events.push(...page.events);
          hasMore = page.hasMore && page.events.length > 0;
        }
        saveTask(db, {
          id: task.id,
          projectId: task.project_id,
          worktree: task.worktree_path,
          status: task.status,
          merged: task.pr?.state === "merged",
          needsHuman:
            task.status === "needs_human" ||
            events.some((event) => event.type === "task.needs_human"),
          reviews: events.filter((event) => event.type === "review.submitted").length,
          updatedAt: task.updated_at,
          sessions: task.sessions.map((session) => ({
            id: session.id,
            harness: session.harness,
            cwd: session.cwd,
            startedAt: session.startedAt,
            endedAt: session.endedAt,
          })),
        });
      }
    }
    keepTasks(db, ids);
  }

  /** @param {PluginJobContext} ctx */
  async function scan({ signal }) {
    const started = Date.now();
    const current = settings();
    const cutoff = started - current.keepDays * DAY;
    const deadline = started + SCAN_BUDGET_MS;
    /** @type {HarnessScan[]} */
    const harnesses = [];
    let complete = true;
    for (const harness of HARNESSES) {
      const keys = KEYS[harness];
      const enabled = current[keys.read] === true;
      const dirs = dirsOf(harness, String(current[keys.dirs] ?? ""));
      /** @type {HarnessScan} */
      const out = {
        harness,
        enabled,
        dirs: dirs.filter((dir) => existsSync(dir)),
        files: 0,
        read: 0,
        sessions: 0,
        error: null,
      };
      harnesses.push(out);
      if (!enabled) continue;
      try {
        if (harness === "opencode") await scanOpencode(out.dirs, cutoff, out);
        else if (!(await scanLines(harness, out.dirs, cutoff, deadline, signal, out)))
          complete = false;
      } catch (error) {
        if (signal.aborted) throw error;
        out.error = error instanceof Error ? error.message : String(error);
      }
    }
    const pruned = prune(db, new Date(cutoff).toISOString());
    let factoryError = null;
    try {
      await syncFactory();
    } catch (error) {
      factoryError = error instanceof Error ? error.message : String(error);
    }
    attribute(db, Date.now());
    const indexed = new Map(counts(db).map((row) => [row.harness, row.sessions]));
    for (const out of harnesses) out.sessions = indexed.get(out.harness) ?? 0;
    /** @type {Scan} */
    const result = {
      at: new Date(started).toISOString(),
      durationMs: Date.now() - started,
      complete,
      pruned,
      harnesses,
      factoryError,
    };
    fctry.kv.set("lastScan", result);
    const failed = harnesses.filter((out) => out.error !== null);
    if (failed.length > 0) {
      throw new Error(
        failed
          .map((out) => `${HARNESS_NAMES[out.harness] ?? out.harness}: ${String(out.error)}`)
          .join("; "),
      );
    }
    if (factoryError !== null) throw new Error(`Reading fctry's tasks failed: ${factoryError}`);
  }

  const schedule = () => {
    fctry.jobs.register("scan", { everyMinutes: settings().intervalMinutes }, scan);
  };
  schedule();
  fctry.settings.onChange(schedule);

  /** What the view needs besides the numbers: what is read, the last scan, what is not read. */
  function status() {
    const current = settings();
    return {
      harnesses: HARNESSES.map((harness) => ({
        harness,
        name: HARNESS_NAMES[harness],
        enabled: current[KEYS[harness].read] === true,
        dirs: dirsOf(harness, String(current[KEYS[harness].dirs] ?? "")).filter((dir) =>
          existsSync(dir),
        ),
      })),
      notRead: NOT_READ.map((harness) => ({ harness, name: HARNESS_NAMES[harness] })),
      keepDays: current.keepDays,
      intervalMinutes: current.intervalMinutes,
      lastScan: /** @type {Scan | undefined} */ (fctry.kv.get("lastScan")) ?? null,
    };
  }

  const days = z.int().min(1).max(3650).optional().describe("The period in days, 30 by default.");
  const project = z.string().min(1).optional().describe("Only this project id.");

  fctry.commands.register({
    name: "sessions.scan",
    description:
      "Read the local harness logs now (only new and changed ones), copy fctry's tasks and attribute every session to the factory or not. Returns what the scan did.",
    input: z.strictObject({}),
    async handler() {
      await fctry.jobs.run("scan");
      return status();
    },
  });
  fctry.commands.register({
    name: "sessions.status",
    description:
      "Which harness logs Sessions reads, which harnesses it cannot read yet, its settings and the last scan.",
    input: z.strictObject({}),
    handler: () => status(),
  });
  fctry.commands.register({
    name: "sessions.list",
    description:
      "List agent sessions in registered projects, newest first: harness, model, start and end, project, branch and directory, and whether and why it counts as a factory session.",
    input: z.strictObject({
      project,
      harness: z.enum(HARNESSES).optional().describe("Only this harness."),
      factory: z
        .boolean()
        .optional()
        .describe("true: only factory sessions; false: only direct ones."),
      days,
      offset: z.int().min(0).optional(),
      limit: z
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe(`Sessions per page, ${String(LIST_LIMIT)} by default.`),
    }),
    handler: (input) =>
      list(db, {
        days: input.days ?? 30,
        projectId: input.project,
        harness: input.harness,
        factory: input.factory,
        offset: input.offset ?? 0,
        limit: input.limit ?? LIST_LIMIT,
        now: Date.now(),
      }),
  });
  fctry.commands.register({
    name: "sessions.stats",
    description:
      "How much agent work in the registered projects ran through fctry tasks and how much bypassed them, over a period: factory and direct sessions, the share through the factory, wall time, tokens and cost per harness and model, a daily series of the share, and per harness what became of the factory tasks (merged, needed a human, review rounds). Read from local harness logs.",
    input: z.strictObject({ days, project }),
    mcp: true,
    handler: (input) => ({
      ...stats(db, { days: input.days ?? 30, projectId: input.project, now: Date.now() }),
      lastScanAt: /** @type {Scan | undefined} */ (fctry.kv.get("lastScan"))?.at ?? null,
    }),
  });
}

/** @typedef {import("./store.mjs").FileRow} FileRow */
