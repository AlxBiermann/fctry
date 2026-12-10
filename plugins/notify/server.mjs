// @ts-check
/**
 * Desktop notifications. Runs inside the fctry daemon and tells the human when a task newly
 * appears under `Needs you`, also when no fctry tab is open. It never decides what needs the
 * human: after task events it re-reads `dashboard.get` and diffs the rows against the last read
 * (see `notifier.mjs`). Delivery is `terminal-notifier` or `osascript` on macOS and `notify-send`
 * on Linux; without one the plugin only says so in `notify.status`.
 */
/** @import { PluginServerApi } from "@fctry/plugin-sdk" */
/** @import { AttentionRow, Notice } from "./notifier.mjs" */
import {
  DELIVERY_WORDS,
  SOURCE_SETTINGS,
  clockText,
  createWatcher,
  findDelivery,
  quietHours,
  runDelivery,
} from "./notifier.mjs";

const TEST_TITLE = "fctry test notification";
const TEST_BODY = "Tasks that need you arrive like this.";

/** The delivery tool on this machine, looked up again on every use so a new install counts. */
const deliveryHere = () =>
  findDelivery({ platform: process.platform, path: process.env.PATH ?? "" });

/** @param {PluginServerApi} fctry */
export default async function register(fctry) {
  const { z } = fctry;

  const quietSetting = () => {
    const values = fctry.settings.get();
    return quietHours(String(values.quietFrom ?? ""), String(values.quietTo ?? ""));
  };
  const settings = () => {
    const values = fctry.settings.get();
    const sources = new Set(
      Object.entries(SOURCE_SETTINGS)
        .filter(([, key]) => values[key] === true)
        .map(([source]) => source),
    );
    const quiet = quietSetting();
    return { sources, quiet: quiet === null || "error" in quiet ? null : quiet };
  };
  /** Records a plugin error: the first line as the message, the rest as detail. */
  const report = async (/** @type {string} */ message) => {
    const [first = message, ...rest] = message.split("\n");
    await fctry.call("error.report", {
      message: `Desktop notification failed: ${first}`,
      ...(rest.length === 0 ? {} : { detail: rest.join("\n") }),
    });
  };
  /** @param {Notice} notice */
  const deliver = async (notice) => {
    const delivery = deliveryHere();
    if (delivery === null) return false;
    await runDelivery(delivery, notice);
    return true;
  };

  const watcher = createWatcher({
    readRows: async () => {
      const dashboard = /** @type {{ needsYou: AttentionRow[] }} */ (
        await fctry.call("dashboard.get", {})
      );
      return dashboard.needsYou;
    },
    deliver,
    settings,
    report,
    base: fctry.url,
  });
  // Attention only changes with a task's events; the others (and this plugin's own error
  // reports) need no read.
  fctry.on("*", (event) => {
    if (event.taskId !== null) watcher.poke();
  });
  fctry.onUnload(() => {
    watcher.stop();
  });
  fctry.settings.onChange(({ keys }) => {
    if (!keys.includes("quietFrom") && !keys.includes("quietTo")) return;
    const quiet = quietSetting();
    if (quiet !== null && "error" in quiet) void report(quiet.error).catch(() => undefined);
  });
  await watcher.start();

  fctry.commands.register({
    name: "notify.status",
    description:
      "Show how desktop notifications are delivered on this machine, which sources notify, the quiet hours and the last notification.",
    input: z.strictObject({}),
    mcp: true,
    handler: () => {
      const delivery = deliveryHere();
      const quiet = quietSetting();
      const { sources } = settings();
      return {
        platform: process.platform,
        delivery: delivery?.kind ?? null,
        command: delivery?.command ?? null,
        clickOpensTask: delivery?.kind === "terminal-notifier",
        summary:
          delivery === null
            ? process.platform === "darwin"
              ? "No delivery available: neither terminal-notifier nor osascript was found."
              : process.platform === "linux"
                ? "No delivery available: notify-send was not found. Install libnotify (the package libnotify-bin or libnotify)."
                : `No delivery available: desktop notifications work on macOS and Linux, not on ${process.platform}.`
            : `Delivered by ${DELIVERY_WORDS[delivery.kind]}.`,
        sources: Object.keys(SOURCE_SETTINGS).filter((source) => sources.has(source)),
        quietHours:
          quiet === null || "error" in quiet
            ? null
            : `${clockText(quiet.from)}–${clockText(quiet.to)}`,
        quietHoursProblem: quiet !== null && "error" in quiet ? quiet.error : null,
        last: watcher.state.last,
        lastError: watcher.state.lastError,
      };
    },
  });

  fctry.commands.register({
    name: "notify.test",
    description:
      "Send a test notification now, regardless of sources and quiet hours, and say which tool delivered it.",
    input: z.strictObject({}),
    human: true,
    handler: async () => {
      const delivery = deliveryHere();
      if (delivery === null) {
        throw fctry.error(
          "conflict",
          `No delivery tool was found on this machine (${process.platform}). See notify.status.`,
        );
      }
      const { exitCode } = await runDelivery(delivery, {
        title: TEST_TITLE,
        body: TEST_BODY,
        url: `${fctry.url}/`,
        group: "fctry-test",
      });
      return { delivery: delivery.kind, command: delivery.command, exitCode };
    },
  });
}
