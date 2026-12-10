// @ts-check
/**
 * The logic of the desktop notifications, free of the daemon: which rows of `Needs you` are new,
 * how they collapse into one notification, quiet hours, and which tool on this machine delivers
 * it with which arguments. `server.mjs` wires it to the plugin API; the tests drive it directly.
 */
import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/** Rows that appear within this window after the first one make one notification. */
export const COLLAPSE_MS = 2000;
/** Events that arrive within this window cause one read of `Needs you`. */
export const DEBOUNCE_MS = 200;
/** How long a delivery tool may run before it is killed and the delivery counts as failed. */
export const DELIVERY_TIMEOUT_MS = 10_000;

/** The sources of `Needs you` by the setting that switches them on. */
export const SOURCE_SETTINGS = /** @type {const} */ ({
  needs_human: "needsHuman",
  blocked: "blocked",
  awaiting_human: "awaitingHuman",
  paused: "paused",
});

/**
 * A row of `dashboard.get` → `needsYou`.
 * @typedef {object} AttentionRow
 * @property {keyof typeof SOURCE_SETTINGS} source
 * @property {string} taskId
 * @property {string} projectId
 * @property {string} projectName
 * @property {string | null} area
 * @property {string} title
 * @property {string} reason
 * @property {string} since
 */

/**
 * One desktop notification.
 * @typedef {object} Notice
 * @property {string} title
 * @property {string} body
 * @property {string} url Where a click goes, where the tool supports it.
 * @property {string} group One notification per group: a newer one replaces it.
 */

/**
 * Quiet hours in minutes after local midnight; `to` before `from` spans midnight.
 * @typedef {{ from: number, to: number }} Quiet
 */

/**
 * What the watcher reads from the settings on every use.
 * @typedef {object} WatchSettings
 * @property {ReadonlySet<string>} sources The sources that notify.
 * @property {Quiet | null} quiet
 */

/**
 * @typedef {"terminal-notifier" | "osascript" | "notify-send"} DeliveryKind
 * @typedef {{ kind: DeliveryKind, command: string }} Delivery
 */

/**
 * Minutes after midnight of `HH:MM` (also `H:MM`); null for anything else.
 * @param {string} text
 */
export function parseClock(text) {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text.trim());
  return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Quiet hours from the two settings: null when both are empty, an error sentence when one is
 * missing or not a time.
 * @param {string} from
 * @param {string} to
 * @returns {Quiet | null | { error: string }}
 */
export function quietHours(from, to) {
  if (from.trim() === "" && to.trim() === "") return null;
  const start = parseClock(from);
  const end = parseClock(to);
  if (start === null || end === null) {
    return {
      error: `Quiet hours need two times like 22:00 and 07:00; got "${from}" and "${to}". They are off until both are set.`,
    };
  }
  return { from: start, to: end };
}

/**
 * Whether `date` (local time) falls in the quiet hours: from inclusive, to exclusive. Equal times
 * are an empty window.
 * @param {Quiet | null} quiet
 * @param {Date} date
 */
export function inQuietHours(quiet, date) {
  if (quiet === null || quiet.from === quiet.to) return false;
  const minutes = date.getHours() * 60 + date.getMinutes();
  return quiet.from < quiet.to
    ? minutes >= quiet.from && minutes < quiet.to
    : minutes >= quiet.from || minutes < quiet.to;
}

/**
 * `HH:MM` of minutes after midnight.
 * @param {number} minutes
 */
export function clockText(minutes) {
  const pad = (/** @type {number} */ value) => String(value).padStart(2, "0");
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/**
 * The task page of a row: `<base>/<area>/<id>`. A plugin kind has no area; its page lives under
 * the Build route, as in the web app.
 * @param {string} base
 * @param {AttentionRow} row
 */
export function rowUrl(base, row) {
  return `${base}/${row.area ?? "build"}/${encodeURIComponent(row.taskId)}`;
}

/**
 * One notification for the rows that appeared: the task with its title and reason, or
 * `3 tasks need you` with one line per task.
 * @param {readonly AttentionRow[]} rows at least one
 * @param {string} base the daemon's address
 * @returns {Notice}
 */
export function noticeFor(rows, base) {
  const [first] = rows;
  if (first === undefined) throw new Error("A notice needs at least one row");
  if (rows.length === 1) {
    return {
      title: `${first.taskId} needs you`,
      body: first.reason === "" ? first.title : `${first.title}\n${first.reason}`,
      url: rowUrl(base, first),
      group: `fctry-${first.taskId}`,
    };
  }
  return {
    title: `${String(rows.length)} tasks need you`,
    body: rows.map((row) => `${row.taskId} ${row.title}`).join("\n"),
    url: `${base}/`,
    group: "fctry-needs-you",
  };
}

/**
 * `text` as the inside of an AppleScript string literal: backslashes, quotes and line breaks escaped.
 * @param {string} text
 */
export function escapeAppleScript(text) {
  return text
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n")
    .replaceAll("\t", "\\t");
}

/**
 * Whether `file` is an executable regular file.
 * @param {string} file
 */
export function isExecutable(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Where macOS keeps tools a daemon started outside a login shell may miss on its PATH: Homebrew
 * on Apple silicon and on Intel, and the system's own.
 */
const MAC_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];

/**
 * The tool that delivers on this machine: on macOS `terminal-notifier` (a click opens the task),
 * else `osascript`; on Linux `notify-send`; null elsewhere or without the tool.
 * @param {{ platform: string, path: string, executable?: (file: string) => boolean }} where
 * @returns {Delivery | null}
 */
export function findDelivery({ platform, path, executable = isExecutable }) {
  const dirs = path.split(delimiter).filter((dir) => dir !== "");
  /** @param {string} name @param {readonly string[]} extra */
  const find = (name, extra = []) => {
    for (const dir of [...dirs, ...extra]) {
      const file = join(dir, name);
      if (executable(file)) return file;
    }
    return null;
  };
  /** @type {[DeliveryKind, readonly string[]][]} */
  const candidates =
    platform === "darwin"
      ? [
          ["terminal-notifier", MAC_DIRS],
          ["osascript", MAC_DIRS],
        ]
      : platform === "linux"
        ? [["notify-send", []]]
        : [];
  for (const [kind, extra] of candidates) {
    const command = find(kind, extra);
    if (command !== null) return { kind, command };
  }
  return null;
}

/**
 * The arguments for `delivery` to show `notice`. Never a shell string: each value is one
 * argument, and AppleScript text is escaped.
 * @param {DeliveryKind} kind
 * @param {Notice} notice
 * @returns {string[]}
 */
export function deliveryArgs(kind, notice) {
  switch (kind) {
    case "terminal-notifier":
      return [
        "-title",
        notice.title,
        "-message",
        notice.body,
        "-open",
        notice.url,
        "-group",
        notice.group,
      ];
    case "osascript":
      return [
        "-e",
        `display notification "${escapeAppleScript(notice.body)}" with title "${escapeAppleScript(notice.title)}"`,
      ];
    case "notify-send":
      return ["--app-name=fctry", "--", notice.title, notice.body];
  }
}

/** What a delivery says about itself in a sentence. */
export const DELIVERY_WORDS = /** @type {const} */ ({
  "terminal-notifier": "terminal-notifier; a click opens the task",
  osascript:
    "osascript (Script Editor); a click does not open the task, install terminal-notifier for that",
  "notify-send": "notify-send",
});

/**
 * Why nothing delivers on `platform`: the tools looked for and where.
 * @param {string} platform
 */
export function missingDelivery(platform) {
  switch (platform) {
    case "darwin":
      return "No delivery tool was found: on macOS fctry looks for terminal-notifier, then osascript, on the daemon's PATH and in /opt/homebrew/bin, /usr/local/bin and /usr/bin.";
    case "linux":
      return "No delivery tool was found: on Linux fctry looks for notify-send on the daemon's PATH. Install libnotify (the package libnotify-bin or libnotify).";
    default:
      return `No delivery tool is available: desktop notifications work on macOS (terminal-notifier or osascript) and on Linux (notify-send), not on ${platform}.`;
  }
}

/** Where to allow a delivery's notifications, and what a click on one does. */
const DELIVERY_NOTES = /** @type {const} */ ({
  "terminal-notifier": {
    allow: "terminal-notifier in System Settings, Notifications",
    click: "A click on a notification opens its task.",
  },
  osascript: {
    allow: "Script Editor in System Settings, Notifications",
    click: "A click does not open the task; install terminal-notifier for that.",
  },
  "notify-send": {
    allow: "fctry in your desktop's notification settings",
    click: "",
  },
});

/**
 * The sentence after a test notification: the tool, its exit status, what a click does, and
 * where to allow it.
 * @param {DeliveryKind} kind
 * @param {number} exitCode
 */
export function testMessage(kind, exitCode) {
  const { allow, click } = DELIVERY_NOTES[kind];
  return `Sent through ${kind} (exit status ${String(exitCode)}). ${click === "" ? "" : `${click} `}If nothing showed, allow notifications for ${allow}.`;
}

/**
 * Runs the tool with a timeout; resolves with exit status 0, rejects with the status or signal
 * and what the tool wrote to stderr.
 * @param {Delivery} delivery
 * @param {Notice} notice
 * @param {number} [timeoutMs]
 * @returns {Promise<{ exitCode: 0 }>}
 */
export function runDelivery(delivery, notice, timeoutMs = DELIVERY_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    execFile(
      delivery.command,
      deliveryArgs(delivery.kind, notice),
      { timeout: timeoutMs, killSignal: "SIGKILL", windowsHide: true },
      (error, _stdout, stderr) => {
        if (error === null) {
          resolve({ exitCode: 0 });
          return;
        }
        const status =
          error.killed === true
            ? `did not finish within ${String(timeoutMs / 1000)} s`
            : typeof error.code === "number"
              ? `exited with status ${String(error.code)}`
              : error.message;
        const detail = String(stderr).trim();
        reject(new Error(`${delivery.kind} ${status}${detail === "" ? "" : `: ${detail}`}`));
      },
    );
  });
}

/**
 * What the watcher last did, for `notify.status`.
 * @typedef {object} WatchState
 * @property {{ at: string, title: string, outcome: "sent" | "quiet" | "no-delivery" } | null} last
 * @property {string | null} lastError
 */

/**
 * @typedef {object} WatcherOptions
 * @property {() => Promise<readonly AttentionRow[]>} readRows
 * @property {(notice: Notice) => Promise<boolean>} deliver false when no tool delivers
 * @property {() => WatchSettings} settings
 * @property {(message: string) => void | Promise<void>} report records a plugin error
 * @property {string} base the daemon's address for task links
 * @property {() => Date} [now]
 * @property {number} [collapseMs]
 * @property {number} [debounceMs]
 */

/**
 * Watches `Needs you`: `start` takes the rows at load as the baseline; after that every `poke`
 * (an event) re-reads the rows, and a task that newly appears in an enabled source notifies,
 * collapsed with the others that appear within `collapseMs`. A task that left and returns is new
 * again. In quiet hours the notification is dropped. A failure is reported once per new message,
 * never retried.
 * @param {WatcherOptions} options
 */
export function createWatcher(options) {
  const {
    readRows,
    deliver,
    settings,
    report,
    base,
    now = () => new Date(),
    collapseMs = COLLAPSE_MS,
    debounceMs = DEBOUNCE_MS,
  } = options;
  /** The tasks under `Needs you` at the last read; null before the baseline. */
  /** @type {Set<string> | null} */
  let known = null;
  /** New rows waiting for the end of their collapse window, by task id. */
  /** @type {Map<string, AttentionRow>} */
  const pending = new Map();
  /** @type {ReturnType<typeof setTimeout> | null} */
  let collapseTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let debounceTimer = null;
  /** @type {Promise<void> | null} */
  let reading = null;
  let again = false;
  let stopped = false;
  /** @type {WatchState} */
  const state = { last: null, lastError: null };

  /** @param {unknown} error */
  const fail = async (error) => {
    const message = error instanceof Error ? error.message : String(error);
    if (message === state.lastError) return;
    state.lastError = message;
    try {
      await report(message);
    } catch {
      // Reporting failed too; the status still shows the error.
    }
  };

  const flush = async () => {
    collapseTimer = null;
    const rows = [...pending.values()].filter((row) => known?.has(row.taskId) === true);
    pending.clear();
    if (rows.length === 0 || stopped) return;
    const notice = noticeFor(rows, base);
    const at = now();
    /** @param {"sent" | "quiet" | "no-delivery"} outcome */
    const done = (outcome) => {
      state.last = { at: at.toISOString(), title: notice.title, outcome };
    };
    if (inQuietHours(settings().quiet, at)) {
      done("quiet");
      return;
    }
    try {
      done((await deliver(notice)) ? "sent" : "no-delivery");
      state.lastError = null;
    } catch (error) {
      await fail(error);
    }
  };

  const read = async () => {
    const rows = await readRows();
    if (stopped) return;
    const ids = new Set(rows.map((row) => row.taskId));
    if (known === null) {
      known = ids;
      return;
    }
    const { sources } = settings();
    for (const row of rows) {
      if (pending.has(row.taskId)) pending.set(row.taskId, row);
      else if (!known.has(row.taskId) && sources.has(row.source)) pending.set(row.taskId, row);
    }
    known = ids;
    if (pending.size > 0 && collapseTimer === null) {
      collapseTimer = setTimeout(() => void flush(), collapseMs);
    }
  };

  /** Reads now, or once more after the read in flight. */
  const refresh = () => {
    if (reading !== null) {
      again = true;
      return reading;
    }
    reading = (async () => {
      do {
        again = false;
        try {
          await read();
        } catch (error) {
          await fail(error);
        }
      } while (again && !stopped);
      reading = null;
    })();
    return reading;
  };

  return {
    state,
    /** Takes the rows at load as the baseline; a failure leaves the next read to take it. */
    start: refresh,
    /** An event: reads the rows once the events of this burst arrived. */
    poke() {
      if (debounceTimer !== null || stopped) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void refresh();
      }, debounceMs);
    },
    stop() {
      stopped = true;
      clearTimeout(collapseTimer ?? undefined);
      clearTimeout(debounceTimer ?? undefined);
      pending.clear();
    },
  };
}
