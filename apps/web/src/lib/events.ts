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

/** A query key prefix: every query of a command, or those whose input contains these fields. */
export type KeyPrefix = readonly [CommandName] | readonly [CommandName, Record<string, string>];

/** Read models that show every task: the boards and Home (with the sidebar numbers). */
const VIEWS: readonly KeyPrefix[] = [["board.get"], ["dashboard.get"]];

/** Task-scoped reads an event type changes besides `task.get`, the boards and Home. */
const TASK_TABS: Partial<Record<EventType, readonly CommandName[]>> = {
  "task.stage_changed": ["diff.files", "stats.get", "task.list"],
  "task.status_changed": ["project.list", "stats.get", "task.list"],
  "task.needs_human": ["stats.get"],
  "task.paused": ["stats.get"],
  "task.continued": ["stats.get"],
  "task.created": ["project.list", "task.list"],
  "task.cancelled": ["project.list", "stats.get", "task.list"],
  "task.reopened": ["project.list", "stats.get", "task.list"],
  "task.updated": ["task.list", "diff.files", "diff.file"],
  "spec.updated": ["spec.get", "proof.list"],
  "spec.frozen": ["spec.get", "proof.list"],
  "spec.criteria_changed": ["spec.get", "proof.list"],
  "decision.added": ["decision.list"],
  "decision.asked": ["decision.list"],
  "decision.answered": ["decision.list"],
  "gate.started": ["gate.get", "diff.files", "diff.file"],
  "gate.finished": ["gate.get", "proof.list", "stats.get"],
  "proof.recorded": ["proof.list"],
  "review.submitted": ["review.get", "stats.get"],
  "finding.resolved": ["review.get"],
};

/** Commands whose input is not the task id; their keys are invalidated whole. */
const UNSCOPED: Partial<Record<CommandName, true>> = {
  "stats.get": true,
  "project.list": true,
  "task.list": true,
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
      return [
        ["plugin.list"],
        ["plugin.get", { id: event.data.pluginId }],
        ["skill.list"],
        ["task.get"],
        ...VIEWS,
      ];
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

/**
 * Follows `/api/events` and applies every event to the cache. The browser resumes a dropped
 * stream with `Last-Event-ID`; when the stream is closed for good (the daemon restarted), a new
 * one starts after the last seen id, or, before any event arrived, every query is refetched.
 *
 * The stream closes on `pagehide`: a page kept in the back/forward cache would otherwise hold its
 * connection, and after a few reloads Chromium's six connections per host are all old streams
 * while every request waits. A page restored from that cache (`pageshow` with `persisted`) opens
 * the stream again after the last seen id. Returns the function that stops following.
 */
export function followEvents(client: QueryClient): () => void {
  let lastId: number | null = null;
  let source: EventSource | null = null;
  let timer: number | undefined;
  let stopped = false;

  function open(): void {
    const stream = new EventSource(
      lastId === null ? "/api/events" : `/api/events?since=${String(lastId)}`,
    );
    source = stream;
    stream.onmessage = (message: MessageEvent<string>) => {
      let raw: unknown;
      try {
        raw = JSON.parse(message.data);
      } catch {
        return;
      }
      const parsed = factoryEventSchema.safeParse(raw);
      if (!parsed.success) return;
      lastId = parsed.data.id;
      applyEvent(client, parsed.data);
      window.dispatchEvent(new CustomEvent(FACTORY_EVENT, { detail: parsed.data }));
    };
    stream.onerror = () => {
      if (stopped || source !== stream || stream.readyState !== EventSource.CLOSED) return;
      reopenLater(RECONNECT_MS);
    };
  }

  function reopenLater(delay: number): void {
    timer = window.setTimeout(() => {
      timer = undefined;
      if (stopped) return;
      if (lastId === null) void client.invalidateQueries();
      window.dispatchEvent(new Event(EVENTS_REOPENED));
      open();
    }, delay);
  }

  function close(): void {
    clearTimeout(timer);
    timer = undefined;
    source?.close();
    source = null;
  }

  function onPageShow(event: PageTransitionEvent): void {
    if (!event.persisted || stopped || source !== null) return;
    reopenLater(0);
  }

  window.addEventListener("pagehide", close);
  window.addEventListener("pageshow", onPageShow);
  open();
  return () => {
    stopped = true;
    window.removeEventListener("pagehide", close);
    window.removeEventListener("pageshow", onPageShow);
    close();
  };
}
