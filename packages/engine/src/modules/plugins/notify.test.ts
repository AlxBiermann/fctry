import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { FctryError } from "@fctry/core";
import type { ErrorRecord, PluginDetail, PluginSummary, PluginValidation } from "@fctry/core";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { improveModule } from "../improve/index.ts";
import { tasksModule } from "../tasks/index.ts";
import { CORE_PLUGIN_DIR, fixture } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { pluginsModule } from "./index.ts";

const NOTIFY_DIR = join(dirname(CORE_PLUGIN_DIR), "notify");
const BASE = "http://127.0.0.1:4780";

type Source = "needs_human" | "blocked" | "awaiting_human" | "paused";
interface Row {
  source: Source;
  taskId: string;
  projectId: string;
  projectName: string;
  area: string | null;
  title: string;
  reason: string;
  since: string;
}
interface Notice {
  title: string;
  body: string;
  url: string;
  group: string;
}
interface Quiet {
  from: number;
  to: number;
}
type Kind = "terminal-notifier" | "osascript" | "notify-send";
interface Watcher {
  state: { last: { title: string; outcome: string } | null; lastError: string | null };
  start(): Promise<void>;
  poke(): void;
  stop(): void;
}
/** The parts of `plugins/notify/notifier.mjs` the tests drive. */
interface Notifier {
  COLLAPSE_MS: number;
  DEBOUNCE_MS: number;
  quietHours(from: string, to: string): Quiet | null | { error: string };
  inQuietHours(quiet: Quiet | null, date: Date): boolean;
  escapeAppleScript(text: string): string;
  findDelivery(where: {
    platform: string;
    path: string;
    executable?: (file: string) => boolean;
  }): { kind: Kind; command: string } | null;
  deliveryArgs(kind: Kind, notice: Notice): string[];
  missingDelivery(platform: string): string;
  createWatcher(options: {
    readRows: () => Promise<readonly Row[]>;
    deliver: (notice: Notice) => Promise<boolean>;
    settings: () => { sources: ReadonlySet<string>; quiet: Quiet | null };
    report: (message: string) => void;
    base: string;
    now?: () => Date;
  }): Watcher;
}

let n: Notifier;

beforeAll(async () => {
  // The plugin is plain JavaScript outside this package, which does not check JS: a static
  // import would have no types, so the module is loaded at runtime and typed by `Notifier`.
  n = (await import(pathToFileURL(join(NOTIFY_DIR, "notifier.mjs")).href)) as Notifier;
});

const row = (
  taskId: string,
  source: Source = "needs_human",
  area: string | null = "build",
): Row => ({
  source,
  taskId,
  projectId: "demo",
  projectName: "Demo",
  area,
  title: `Title of ${taskId}`,
  reason: `Reason of ${taskId}`,
  since: "2026-12-10T08:00:00.000Z",
});

const ALL_BUT_PAUSED = new Set(["needs_human", "blocked", "awaiting_human"]);

describe("the notify watcher", () => {
  let rows: Row[];
  let sent: Notice[];
  let reported: string[];
  let sources: Set<string>;
  let quiet: Quiet | null;
  let now: Date;
  let deliver: (notice: Notice) => Promise<boolean>;
  let watcher: Watcher;

  beforeEach(async () => {
    vi.useFakeTimers();
    rows = [row("B-1")];
    sent = [];
    reported = [];
    sources = ALL_BUT_PAUSED;
    quiet = null;
    now = new Date(2026, 11, 10, 12, 0);
    deliver = (notice) => {
      sent.push(notice);
      return Promise.resolve(true);
    };
    watcher = n.createWatcher({
      readRows: () => Promise.resolve(rows),
      deliver: (notice) => deliver(notice),
      settings: () => ({ sources, quiet }),
      report: (message) => {
        reported.push(message);
      },
      base: BASE,
      now: () => now,
    });
    await watcher.start();
  });

  afterEach(() => {
    watcher.stop();
    vi.useRealTimers();
  });

  /** An event, then the debounce and the collapse window. */
  const settle = async () => {
    watcher.poke();
    await vi.advanceTimersByTimeAsync(n.DEBOUNCE_MS + n.COLLAPSE_MS);
  };

  it("takes the rows at load as the baseline and notifies a new row once, with its link", async () => {
    await settle();
    expect(sent).toEqual([]);
    rows = [row("B-1"), row("R-2", "awaiting_human", "refine")];
    await settle();
    await settle();
    expect(sent).toEqual([
      {
        title: "R-2 needs you",
        body: "Title of R-2\nReason of R-2",
        url: `${BASE}/refine/R-2`,
        group: "fctry-R-2",
      },
    ]);
    expect(watcher.state.last).toMatchObject({ title: "R-2 needs you", outcome: "sent" });
  });

  it("collapses rows that appear within the window into one notification", async () => {
    rows = [row("B-1"), row("B-2")];
    watcher.poke();
    await vi.advanceTimersByTimeAsync(n.DEBOUNCE_MS + n.COLLAPSE_MS - 500);
    expect(sent).toEqual([]);
    rows = [row("B-1"), row("B-2"), row("B-3"), row("X-4", "blocked", null)];
    await settle();
    expect(sent).toEqual([
      {
        title: "3 tasks need you",
        body: "B-2 Title of B-2\nB-3 Title of B-3\nX-4 Title of X-4",
        url: `${BASE}/`,
        group: "fctry-needs-you",
      },
    ]);
  });

  it("notifies again for a task that left Needs you and returned, not while it stays", async () => {
    rows = [row("B-1", "blocked")];
    await settle();
    rows = [];
    await settle();
    rows = [row("B-1", "awaiting_human")];
    await settle();
    expect(sent.map((notice) => notice.title)).toEqual(["B-1 needs you"]);
  });

  it("notifies only the enabled sources, paused off by default", async () => {
    rows = [row("B-1"), row("B-2", "paused")];
    await settle();
    expect(sent).toEqual([]);
    sources = new Set(["paused"]);
    rows = [row("B-1"), row("B-2", "paused"), row("B-3", "paused"), row("B-4", "blocked")];
    await settle();
    expect(sent.map((notice) => notice.title)).toEqual(["B-3 needs you"]);
  });

  it("drops a notification in quiet hours across midnight instead of queueing it", async () => {
    quiet = { from: 22 * 60, to: 7 * 60 };
    now = new Date(2026, 11, 10, 23, 30);
    rows = [row("B-1"), row("B-2")];
    await settle();
    expect(sent).toEqual([]);
    expect(watcher.state.last).toMatchObject({ title: "B-2 needs you", outcome: "quiet" });
    now = new Date(2026, 11, 11, 7, 0);
    await settle();
    expect(sent).toEqual([]);
    rows = [row("B-1"), row("B-2"), row("B-3")];
    await settle();
    expect(sent.map((notice) => notice.title)).toEqual(["B-3 needs you"]);
  });

  it("records a failing delivery once, without retrying, and again after a success", async () => {
    let fail = true;
    deliver = (notice) => {
      if (fail) return Promise.reject(new Error("terminal-notifier exited with status 1"));
      sent.push(notice);
      return Promise.resolve(true);
    };
    rows = [row("B-1"), row("B-2")];
    await settle();
    rows = [row("B-1"), row("B-2"), row("B-3")];
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reported).toEqual(["terminal-notifier exited with status 1"]);
    expect(watcher.state.lastError).toBe("terminal-notifier exited with status 1");
    fail = false;
    rows = [row("B-1"), row("B-2"), row("B-3"), row("B-4")];
    await settle();
    expect(sent.map((notice) => notice.title)).toEqual(["B-4 needs you"]);
    expect(watcher.state.lastError).toBeNull();
    fail = true;
    rows = [row("B-1"), row("B-2"), row("B-3"), row("B-4"), row("B-5")];
    await settle();
    expect(reported).toHaveLength(2);
  });
});

describe("quiet hours", () => {
  it("parse two times, span midnight and refuse half a setting", () => {
    expect(n.quietHours("", " ")).toBeNull();
    expect(n.quietHours("22:00", "7:00")).toEqual({ from: 1320, to: 420 });
    expect(n.quietHours("22:00", "")).toEqual({
      error:
        'Quiet hours need two times like 22:00 and 07:00; got "22:00" and "". They are off until both are set.',
    });
    expect(n.quietHours("24:00", "07:00")).toHaveProperty("error");
    const night = { from: 1320, to: 420 };
    const at = (hours: number, minutes = 0) => new Date(2026, 11, 10, hours, minutes);
    expect(
      [at(21, 59), at(22), at(0, 30), at(6, 59), at(7)].map((date) => n.inQuietHours(night, date)),
    ).toEqual([false, true, true, true, false]);
    const day = { from: 9 * 60, to: 17 * 60 };
    expect([at(8, 59), at(9), at(16, 59), at(17)].map((date) => n.inQuietHours(day, date))).toEqual(
      [false, true, true, false],
    );
    expect(n.inQuietHours({ from: 60, to: 60 }, at(1))).toBe(false);
  });
});

describe("delivery", () => {
  const notice: Notice = {
    title: 'B-1 needs you "now"',
    body: 'Fix C:\\temp "quoted"\nsecond line',
    url: `${BASE}/build/B-1`,
    group: "fctry-B-1",
  };

  it("picks terminal-notifier, then osascript on macOS, notify-send on Linux, none elsewhere", () => {
    const on =
      (...files: string[]) =>
      (file: string) =>
        files.includes(file);
    expect(
      n.findDelivery({
        platform: "darwin",
        path: "/usr/bin:/custom/bin",
        executable: on("/usr/bin/osascript", "/custom/bin/terminal-notifier"),
      }),
    ).toEqual({ kind: "terminal-notifier", command: "/custom/bin/terminal-notifier" });
    // A daemon started outside a login shell still finds Homebrew's terminal-notifier.
    expect(
      n.findDelivery({
        platform: "darwin",
        path: "/usr/bin:/bin",
        executable: on("/usr/bin/osascript", "/opt/homebrew/bin/terminal-notifier"),
      }),
    ).toEqual({ kind: "terminal-notifier", command: "/opt/homebrew/bin/terminal-notifier" });
    expect(
      n.findDelivery({ platform: "darwin", path: "/bin", executable: on("/usr/bin/osascript") }),
    ).toEqual({ kind: "osascript", command: "/usr/bin/osascript" });
    expect(
      n.findDelivery({
        platform: "linux",
        path: "/usr/local/bin:/usr/bin",
        executable: on("/usr/bin/notify-send", "/usr/bin/osascript"),
      }),
    ).toEqual({ kind: "notify-send", command: "/usr/bin/notify-send" });
    expect(n.findDelivery({ platform: "linux", path: "/usr/bin", executable: on() })).toBeNull();
    expect(
      n.findDelivery({ platform: "win32", path: "/usr/bin", executable: () => true }),
    ).toBeNull();
  });

  it("says which tools it looked for when none delivers", () => {
    expect(n.missingDelivery("darwin")).toBe(
      "No delivery tool was found: on macOS fctry looks for terminal-notifier, then osascript, on the daemon's PATH and in /opt/homebrew/bin, /usr/local/bin and /usr/bin.",
    );
    expect(n.missingDelivery("linux")).toBe(
      "No delivery tool was found: on Linux fctry looks for notify-send on the daemon's PATH. Install libnotify (the package libnotify-bin or libnotify).",
    );
    expect(n.missingDelivery("win32")).toBe(
      "No delivery tool is available: desktop notifications work on macOS (terminal-notifier or osascript) and on Linux (notify-send), not on win32.",
    );
  });

  it("passes every value as its own argument and escapes AppleScript text", () => {
    expect(n.escapeAppleScript('say "hi" \\ there\nnext\r\tend')).toBe(
      'say \\"hi\\" \\\\ there\\nnext\\r\\tend',
    );
    expect(n.deliveryArgs("osascript", notice)).toEqual([
      "-e",
      'display notification "Fix C:\\\\temp \\"quoted\\"\\nsecond line" with title "B-1 needs you \\"now\\""',
    ]);
    expect(n.deliveryArgs("terminal-notifier", notice)).toEqual([
      "-title",
      notice.title,
      "-message",
      notice.body,
      "-open",
      notice.url,
      "-group",
      "fctry-B-1",
    ]);
    expect(n.deliveryArgs("notify-send", notice)).toEqual([
      "--app-name=fctry",
      "--",
      notice.title,
      notice.body,
    ]);
  });
});

describe.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
  "the notify plugin",
  () => {
    let f: Fixture;
    let calls: string;
    const path = process.env.PATH;

    beforeEach(async () => {
      f = await fixture([tasksModule, improveModule, pluginsModule]);
      await f.call("project.add", { path: f.repo });
      // Stand-ins for the delivery tools: each call appends its arguments, each ended by the unit
      // separator U+001F, then the record separator U+001E: an argument may be `--` or hold a line break.
      const bin = join(f.root, "bin");
      calls = join(f.root, "calls.bin");
      mkdirSync(bin);
      for (const name of ["terminal-notifier", "notify-send"]) {
        writeFileSync(
          join(bin, name),
          `#!/bin/sh\nprintf '%s\\037' "$@" >> '${calls}'\nprintf '\\036' >> '${calls}'\n`,
        );
        chmodSync(join(bin, name), 0o755);
      }
      process.env.PATH = `${bin}:${path ?? ""}`;
    });

    afterEach(async () => {
      process.env.PATH = path;
      await f.cleanup();
    });

    /** The argument lists of the calls so far, in order. */
    const callsMade = () =>
      existsSync(calls)
        ? readFileSync(calls, "utf8")
            .split("\u001e")
            .slice(0, -1)
            .map((call) => call.split("\u001f").slice(0, -1))
        : [];
    const ask = async (title: string) => {
      const { id } = await f.call<{ id: string }>("task.create", {
        project: "demo",
        kind: "refine",
        title,
      });
      await f.call("task.start", { id }, "agent");
      await f.call("decision.ask", { id, question: "Which one?" }, "agent");
      return id;
    };

    it("ships beside the core plugin, valid and waiting for approval", async () => {
      const listed = await f.call<PluginSummary[]>("plugin.list", {});
      expect(listed.find((plugin) => plugin.id === "notify")).toMatchObject({
        scope: "global",
        state: "needs_approval",
      });
      expect(await f.call<PluginValidation>("plugin.validate", { path: NOTIFY_DIR })).toEqual({
        ok: true,
        problems: [],
      });
    });

    it("notifies a task that newly needs you, not the ones at load, and sends a test on request", async () => {
      await ask("Known before load");
      expect(await f.call<PluginSummary>("plugin.approve", { id: "notify" }, "ui")).toMatchObject({
        state: "enabled",
      });
      const id = await ask("Pick a retry policy");
      // The stand-in writes its arguments before it exits; the delivery counts once it exited.
      await vi.waitFor(
        async () => {
          expect(await f.call("notify.status", {}, "agent")).toMatchObject({
            last: { outcome: "sent" },
          });
        },
        { timeout: 5000, interval: 100 },
      );
      expect(callsMade()).toHaveLength(1);
      const kind = process.platform === "darwin" ? "terminal-notifier" : "notify-send";
      const [args] = callsMade();
      expect(args).toEqual(
        kind === "terminal-notifier"
          ? [
              "-title",
              `${id} needs you`,
              "-message",
              "Pick a retry policy\n1 question waits for your answer",
              "-open",
              `${BASE}/refine/${id}`,
              "-group",
              `fctry-${id}`,
            ]
          : [
              "--app-name=fctry",
              "--",
              `${id} needs you`,
              "Pick a retry policy\n1 question waits for your answer",
            ],
      );

      expect(await f.call("notify.status", {}, "agent")).toMatchObject({
        delivery: kind,
        clickOpensTask: kind === "terminal-notifier",
        sources: ["needs_human", "blocked", "awaiting_human"],
        quietHours: null,
        last: { title: `${id} needs you`, outcome: "sent" },
        lastError: null,
      });
      const refused = await f.call("notify.test", {}, "agent").catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(FctryError);
      expect((refused as FctryError).code).toBe("forbidden_actor");
      expect(await f.call("notify.test", {}, "ui")).toMatchObject({
        delivery: kind,
        exitCode: 0,
        message:
          kind === "terminal-notifier"
            ? "Sent through terminal-notifier (exit status 0). A click on a notification opens its task. If nothing showed, allow notifications for terminal-notifier in System Settings, Notifications."
            : "Sent through notify-send (exit status 0). If nothing showed, allow notifications for fctry in your desktop's notification settings.",
      });
      // The plugin page and Settings, Notifications offer the same command as a button while the
      // plugin is loaded; the plugin adds no page of its own.
      const detail = await f.call<PluginDetail>("plugin.get", { id: "notify" });
      expect(detail.buttons).toEqual([
        {
          command: "notify.test",
          title: "Send test notification",
          help: "Sends one now, whatever the sources and quiet hours say.",
          available: true,
          reason: null,
        },
      ]);
      expect(detail.manifest).not.toHaveProperty("ui");
      expect(detail.manifest).not.toHaveProperty("views");
      expect(detail.files.map((file) => file.path)).not.toContain("ui.mjs");
      expect(callsMade()).toHaveLength(2);
      expect(await f.call<ErrorRecord[]>("error.list", {})).toEqual([]);
    }, 10_000);
  },
);
