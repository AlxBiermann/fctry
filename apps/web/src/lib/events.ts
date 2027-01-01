import {
  factoryEventSchema,
  type Board,
  type Card,
  type CommandName,
  type EventCheck,
  type EventType,
  type FactoryEvent,
  type GateCheckState,
  type GateSummary,
  type GateView,
  type LampState,
  type TaskDetail,
} from "@fctry/core";
import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { elect } from "./leader.ts";

/** A query key prefix: every query of a command, or those whose input contains these fields. */
export type KeyPrefix = readonly [CommandName] | readonly [CommandName, Record<string, string>];

/** Read models that show every task: the boards and Home (with the sidebar numbers). */
const VIEWS: readonly KeyPrefix[] = [["board.get"], ["dashboard.get"]];

/** Activating a plugin can add a runtime, change role choices and enable terminal controls. */
export const PLUGIN_REFRESH: readonly KeyPrefix[] = [
  ["plugin.list"],
  ["skill.list"],
  ["settings.get"],
  ["settings.agents"],
  ["task.list"],
  ["task.get"],
  ...VIEWS,
];

/** Task-scoped reads an event type changes besides `task.get`, the boards and Home. */
const TASK_TABS: Partial<Record<EventType, readonly CommandName[]>> = {
  "task.stage_changed": ["diff.files", "stats.get", "task.list"],
  "task.overridden": ["project.list", "stats.get", "task.list", "agent.list", "agent.inspect"],
  "task.status_changed": ["project.list", "stats.get", "task.list"],
  "task.needs_human": ["stats.get"],
  "task.paused": ["stats.get", "agent.list", "agent.inspect"],
  "task.continued": ["stats.get", "agent.list", "agent.inspect"],
  "task.created": ["project.list", "task.list"],
  "task.cancelled": ["project.list", "stats.get", "task.list"],
  "task.reopened": ["project.list", "stats.get", "task.list"],
  "task.updated": ["task.list", "diff.files", "diff.file", "agent.list"],
  "spec.updated": ["spec.get", "proof.list"],
  "spec.frozen": ["spec.get", "proof.list"],
  "spec.criteria_changed": ["spec.get", "proof.list"],
  "decision.added": ["decision.list"],
  "decision.asked": ["decision.list"],
  "decision.answered": ["decision.list"],
  "gate.started": ["gate.get", "diff.files", "diff.file"],
  "gate.finished": ["gate.get", "proof.list", "stats.get"],
  "proof.recorded": ["proof.list"],
  "proof.removed": ["proof.list"],
  "review.submitted": ["review.get", "stats.get"],
  "finding.resolved": ["review.get"],
  // A run's state, approvals and sessions; the Agents page reads a working run's log on a timer.
  "agent.state_changed": ["agent.list", "agent.inspect", "task.list"],
  // An idle run can switch model or effort without a state change.
  "agent.model_changed": ["agent.list", "agent.inspect"],
  "session.started": ["agent.list", "agent.inspect"],
  "session.ended": ["agent.list", "agent.inspect"],
};

/** Commands whose input is not the task id; their keys are invalidated whole. */
const UNSCOPED: Partial<Record<CommandName, true>> = {
  "stats.get": true,
  "project.list": true,
  "task.list": true,
  "agent.list": true,
};

/**
 * The queries an event makes stale. Task events touch the boards, Home, the task's `task.get` and
 * the tabs the event changes; project, plugin, correction and error events touch their admin
 * reads. `gate.check_finished` changes nothing here: {@link patchGateCheck} updates the lamps in
 * place.
 */
export function invalidationKeys(event: FactoryEvent): KeyPrefix[] {
  switch (event.type) {
    case "gate.check_finished":
      return [];
    case "project.added":
    case "project.removed":
      return [
        ["project.list"],
        ["project.get"],
        ["gate.config"],
        ["stats.get"],
        ["plugin.list"],
        ...VIEWS,
      ];
    case "plugin.loaded":
    case "plugin.error":
      // A plugin can patch processes and add actions, so every open task may change.
      return [...PLUGIN_REFRESH, ["plugin.get", { id: event.data.pluginId }]];
    case "correction.added":
      return [["correction.list"], ["correction.report"]];
    case "error.reported":
      return [["error.list"], ["dashboard.get"]];
    default: {
      const id = event.taskId;
      if (id === null) return [...VIEWS];
      const tabs = TASK_TABS[event.type] ?? [];
      return [
        ...VIEWS,
        ["task.get", { id }],
        ["task.events", { id }],
        ...tabs.map((name): KeyPrefix => (UNSCOPED[name] === true ? [name] : [name, { id }])),
      ];
    }
  }
}

const LAMP: Readonly<Record<GateCheckState["status"], LampState>> = {
  pass: "ok",
  fail: "fail",
  skip: "skip",
  run: "run",
  wait: "wait",
};

/**
 * The checks of a run after `check` finished: it replaces the check of the same id (or is
 * appended), and the first waiting check after it is running, because the runner goes on with it.
 */
export function applyCheck(checks: readonly GateCheckState[], check: EventCheck): GateCheckState[] {
  const index = checks.findIndex((entry) => entry.id === check.id);
  const next = index === -1 ? [...checks, check] : checks.with(index, check);
  if (check.status === "run" || check.status === "wait") return next;
  const at = index === -1 ? next.length - 1 : index;
  const waiting = next.findIndex((entry, position) => position > at && entry.status === "wait");
  if (waiting === -1) return next;
  const following = next[waiting];
  return following === undefined ? next : next.with(waiting, { ...following, status: "run" });
}

/** A card's gate summary over the patched checks. */
function summaryOf(summary: GateSummary, checks: readonly GateCheckState[]): GateSummary {
  return {
    ...summary,
    running: checks.find((check) => check.status === "run")?.id ?? null,
    failed: checks.filter((check) => check.status === "fail").map((check) => check.id),
    lamps: checks.map((check) => ({ id: check.id, state: LAMP[check.status] })),
  };
}

/**
 * Applies `gate.check_finished` to the cached gate of its task: the run of `gate.get`, the gate
 * of `task.get`, and the lamp strip of the task's card on every cached board. Caches of another
 * run stay as they are.
 */
export function patchGateCheck(
  client: QueryClient,
  event: FactoryEvent<"gate.check_finished">,
): void {
  const id = event.taskId;
  if (id === null) return;
  const { runId, check } = event.data;

  client.setQueriesData<GateView>({ queryKey: ["gate.get", { id }] }, (view) =>
    view?.run?.id === runId
      ? { ...view, run: { ...view.run, checks: applyCheck(view.run.checks, check) } }
      : view,
  );
  client.setQueriesData<TaskDetail>({ queryKey: ["task.get", { id }] }, (task) =>
    task?.gate?.id === runId
      ? { ...task, gate: { ...task.gate, checks: applyCheck(task.gate.checks, check) } }
      : task,
  );
  const holdsRun = (card: Card) => card.id === id && card.gate?.runId === runId;
  client.setQueriesData<Board>({ queryKey: ["board.get"] }, (board) => {
    if (board?.columns.some((column) => column.cards.some(holdsRun)) !== true) return board;
    return {
      ...board,
      columns: board.columns.map((column) =>
        column.cards.some(holdsRun)
          ? {
              ...column,
              cards: column.cards.map((card) => {
                if (card.gate === null || !holdsRun(card)) return card;
                const checks = applyCheck(
                  card.gate.lamps.map((lamp): GateCheckState => ({
                    id: lamp.id,
                    status: lamp.state === "ok" ? "pass" : lamp.state,
                    lines: [],
                    fix: null,
                    reason: null,
                    durationMs: null,
                  })),
                  check,
                );
                return { ...card, gate: summaryOf(card.gate, checks) };
              }),
            }
          : column,
      ),
    };
  });
}

/** Applies one event to the query cache: the lamp patch, then the invalidations. */
export function applyEvent(client: QueryClient, event: FactoryEvent): void {
  if (event.type === "gate.check_finished") patchGateCheck(client, event);
  for (const queryKey of invalidationKeys(event)) {
    void client.invalidateQueries({ queryKey });
  }
}

/** Delay before opening a new stream after the daemon closed the last one. */
const RECONNECT_MS = 2000;

/** The window event `followEvents` dispatches right before it opens a stream again. */
export const EVENTS_REOPENED = "fctry:events-reopened";

/**
 * The window event that carries every factory event the page receives (detail: the
 * FactoryEvent); plugin elements listen to it.
 */
export const FACTORY_EVENT = "fctry:event";

/** The Web Lock of the one tab that holds the stream; locks are per origin, so per daemon. */
const EVENTS_LOCK = "fctry-events";

/** The channel on which the tab holding the stream passes it on to the other tabs. */
const EVENTS_CHANNEL = "fctry-events";

/**
 * What travels on {@link EVENTS_CHANNEL}: from the holder a factory event (checked again on
 * receipt), its last id (`reset` when the id went down: another store behind the same origin),
 * or that its stream was opened again; from a new tab a hello, which the holder answers with its
 * last id.
 */
const relayedSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("event"), event: z.unknown() }),
  z.object({ type: z.literal("cursor"), id: z.int().min(0), reset: z.boolean() }),
  z.object({ type: z.literal("reopened") }),
  z.object({ type: z.literal("hello") }),
]);
type Relayed = z.infer<typeof relayedSchema>;

/**
 * Follows `/api/events` and applies every event to the cache. Only one tab of the origin holds
 * the stream (the holder of {@link EVENTS_LOCK}) and relays what it gets on
 * {@link EVENTS_CHANNEL}; every tab applies it alike. One stream for all tabs keeps Chromium's six
 * connections per host free for requests, however many tabs are open.
 *
 * Every tab keeps the last event id it saw, starting from the id the stream starts after (its
 * `cursor` event), and applies each event once. When the holder closes, the next tab takes over
 * and resumes after that id, so no event is lost in between. Without Web Locks or
 * `BroadcastChannel` every tab holds its own stream. The browser resumes a dropped stream with
 * `Last-Event-ID`; when the stream is closed for good (the daemon restarted), a new one starts
 * after the last seen id, or, before any id is known, every query is refetched.
 *
 * The tab leaves on `pagehide`: a page kept in the back/forward cache would otherwise hold the
 * stream or the lock. A page restored from that cache (`pageshow` with `persisted`) missed what
 * was relayed meanwhile, so it refetches every query and joins again. Returns the function that
 * stops following.
 */
export function followEvents(client: QueryClient): () => void {
  let lastId: number | null = null;
  let source: EventSource | null = null;
  let channel: BroadcastChannel | null = null;
  let leave: (() => void) | null = null;
  let leading = false;
  let timer: number | undefined;
  let stopped = false;

  /**
   * Applies one event, from this tab's stream or relayed; null when `raw` is not one or was
   * applied already (a late relay of the previous holder that the new holder replays).
   */
  function receive(raw: unknown): FactoryEvent | null {
    const parsed = factoryEventSchema.safeParse(raw);
    if (!parsed.success || (lastId !== null && parsed.data.id <= lastId)) return null;
    lastId = parsed.data.id;
    applyEvent(client, parsed.data);
    window.dispatchEvent(new CustomEvent(FACTORY_EVENT, { detail: parsed.data }));
    return parsed.data;
  }

  function reopened(): void {
    if (lastId === null) void client.invalidateQueries();
    window.dispatchEvent(new Event(EVENTS_REOPENED));
  }

  function relay(message: Relayed): void {
    channel?.postMessage(message);
  }

  function onRelayed(message: MessageEvent<unknown>): void {
    const parsed = relayedSchema.safeParse(message.data);
    if (!parsed.success) return;
    const relayed = parsed.data;
    if (relayed.type === "hello") {
      if (leading && lastId !== null) relay({ type: "cursor", id: lastId, reset: false });
      return;
    }
    // The holder's own stream replays what a late relay of the previous holder carries.
    if (leading) return;
    if (relayed.type === "event") receive(relayed.event);
    else if (relayed.type === "cursor") {
      if (relayed.reset || lastId === null || relayed.id > lastId) lastId = relayed.id;
      if (relayed.reset) void client.resetQueries();
    } else reopened();
  }

  function open(): void {
    const stream = new EventSource(
      lastId === null ? "/api/events" : `/api/events?since=${String(lastId)}`,
    );
    source = stream;
    // The stream's own cursor is exact. It is below the last id only when another store answers
    // behind the same origin; then the other tabs take it over too.
    stream.addEventListener("cursor", (message: MessageEvent<string>) => {
      const id = Number(message.data);
      if (!Number.isSafeInteger(id) || id < 0) return;
      const reset = lastId !== null && id < lastId;
      lastId = id;
      // IDs (including task IDs) can be reused by the new store. Drop old answers even
      // for inactive tabs and refetch active queries without waiting for another event.
      if (reset) void client.resetQueries();
      relay({ type: "cursor", id, reset });
    });
    stream.onmessage = (message: MessageEvent<string>) => {
      let raw: unknown;
      try {
        raw = JSON.parse(message.data);
      } catch {
        return;
      }
      const event = receive(raw);
      if (event !== null) relay({ type: "event", event });
    };
    stream.onerror = () => {
      if (source !== stream || stream.readyState !== EventSource.CLOSED) return;
      reopenLater(RECONNECT_MS);
    };
  }

  function reopenLater(delay: number): void {
    timer = window.setTimeout(() => {
      timer = undefined;
      if (!leading) return;
      reopened();
      relay({ type: "reopened" });
      open();
    }, delay);
  }

  function join(): void {
    // Sharing takes both: the lock elects the holder, the channel carries what it gets.
    const locks = typeof BroadcastChannel === "undefined" ? undefined : navigator.locks;
    if (locks !== undefined) {
      channel = new BroadcastChannel(EVENTS_CHANNEL);
      channel.onmessage = onRelayed;
    }
    leave = elect(locks, EVENTS_LOCK, () => {
      leading = true;
      open();
    });
    relay({ type: "hello" });
  }

  function part(): void {
    leave?.();
    leave = null;
    leading = false;
    clearTimeout(timer);
    timer = undefined;
    source?.close();
    source = null;
    channel?.close();
    channel = null;
  }

  function onPageShow(event: PageTransitionEvent): void {
    if (!event.persisted || stopped || leave !== null) return;
    void client.invalidateQueries();
    window.dispatchEvent(new Event(EVENTS_REOPENED));
    join();
  }

  window.addEventListener("pagehide", part);
  window.addEventListener("pageshow", onPageShow);
  join();
  return () => {
    stopped = true;
    window.removeEventListener("pagehide", part);
    window.removeEventListener("pageshow", onPageShow);
    part();
  };
}
