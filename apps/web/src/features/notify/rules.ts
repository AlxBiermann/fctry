import type { AttentionRow } from "@fctry/core";
import { runHref, taskHref } from "../cards/link.tsx";

/** New rows within this window after the first one make one notification. */
export const COLLAPSE_MS = 1000;

/** A browser notification as fctry shows it. */
export interface Notice {
  title: string;
  body: string;
  /** One notification per tag: a newer one replaces it, so a task never stacks. */
  tag: string;
  /** Where a click on the notification goes. */
  href: string;
}

/**
 * The detail page of a row's task, on the tab that shows why it waits when the row names one.
 * A plugin kind has no area; its detail page lives under the Build route.
 */
export function rowHref(row: AttentionRow): string {
  if (row.runId !== undefined) return runHref(row.runId, row.projectId);
  const href = taskHref(row.area ?? "build", row.taskId);
  const tab = "tab" in row && typeof row.tab === "string" ? row.tab : null;
  return tab === null ? href : `${href}?tab=${encodeURIComponent(tab)}`;
}

/** One notification for the rows that appeared: the task itself, or `3 tasks need you`. */
export function noticeFor(rows: readonly AttentionRow[]): Notice | null {
  const [first] = rows;
  if (first === undefined) return null;
  if (rows.length === 1) {
    return {
      title: `${first.taskId} needs you`,
      body: `${first.reason}\n${first.projectName}`,
      tag: first.taskId,
      href: rowHref(first),
    };
  }
  return {
    title: `${String(rows.length)} tasks need you`,
    body: rows.map((row) => `${row.taskId} ${row.title}`).join("\n"),
    tag: "needs-you",
    href: "/",
  };
}

/** What the browser can do with notifications on this page. */
export type PermissionState = "unsupported" | "default" | "granted" | "denied";

/** The permission of a scope like `globalThis`; `Notification` missing means not supported. */
export function permissionOf(scope: {
  Notification?: { readonly permission: NotificationPermission } | undefined;
}): PermissionState {
  return scope.Notification === undefined ? "unsupported" : scope.Notification.permission;
}

/** The permission in words, for Settings; a blocked one says how to unblock it. */
export const PERMISSION_WORDS: Readonly<Record<PermissionState, string>> = {
  granted: "Allowed in this browser.",
  denied:
    "Blocked in this browser. To unblock, open the site settings from the icon left of the address, allow notifications, then reload the page.",
  default: "Not asked yet. The browser asks when you choose Allow notifications.",
  unsupported: "This browser does not support notifications.",
};

export interface NotifyContext {
  permission: PermissionState;
  /** The fctry switch in Settings, independent of the browser permission. */
  enabled: boolean;
  /** This tab won the election: with several fctry tabs open only one notifies. */
  leader: boolean;
  visible: boolean;
  focused: boolean;
}

/** A notification may be shown: allowed, switched on, this tab notifies and is not looked at. */
export function mayNotify(context: NotifyContext): boolean {
  return (
    context.permission === "granted" &&
    context.enabled &&
    context.leader &&
    !(context.visible && context.focused)
  );
}

/** Runs `run` after `ms`; returns the function that cancels it. */
export type Schedule = (run: () => void, ms: number) => () => void;

const timeout: Schedule = (run, ms) => {
  const timer = setTimeout(run, ms);
  return () => {
    clearTimeout(timer);
  };
};

export interface NeedsYouNotifierOptions {
  /** Asked when a notification is due; false drops it. */
  canNotify: () => boolean;
  show: (notice: Notice) => void;
  schedule?: Schedule;
}

/**
 * Decides which `Needs you` rows notify. The first snapshot, and the first after {@link reset}, is
 * the baseline: its rows were there already. A task that appears later notifies once; rows that
 * appear within {@link COLLAPSE_MS} of each other make one notification. A task that left the
 * list before the notification is due is dropped; one that leaves and comes back notifies again.
 */
export class NeedsYouNotifier {
  #seen: ReadonlyMap<string, AttentionRow> | null = null;
  readonly #pending = new Set<string>();
  #cancel: (() => void) | null = null;
  readonly #options: NeedsYouNotifierOptions;

  constructor(options: NeedsYouNotifierOptions) {
    this.#options = options;
  }

  /** The rows of the latest `dashboard.get`. */
  snapshot(rows: readonly AttentionRow[]): void {
    const previous = this.#seen;
    const seen = new Map(rows.map((row) => [row.taskId, row]));
    this.#seen = seen;
    if (previous === null) return;
    for (const id of this.#pending) if (!seen.has(id)) this.#pending.delete(id);
    for (const id of seen.keys()) if (!previous.has(id)) this.#pending.add(id);
    if (this.#pending.size === 0) {
      this.#stopTimer();
    } else if (this.#cancel === null) {
      const schedule = this.#options.schedule ?? timeout;
      this.#cancel = schedule(() => {
        this.#cancel = null;
        this.#flush();
      }, COLLAPSE_MS);
    }
  }

  /** The next snapshot is a new baseline (the event stream was opened again). */
  reset(): void {
    this.#seen = null;
    this.#pending.clear();
    this.#stopTimer();
  }

  #flush(): void {
    const seen = this.#seen;
    const rows = [...this.#pending].flatMap((id) => seen?.get(id) ?? []);
    this.#pending.clear();
    const notice = noticeFor(rows);
    if (notice !== null && this.#options.canNotify()) this.#options.show(notice);
  }

  #stopTimer(): void {
    this.#cancel?.();
    this.#cancel = null;
  }
}
