import type { EventType, FactoryEvent } from "@fctry/core";

/**
 * Session bookkeeping: true, but said again by the events around it (a session that ended because
 * it was replaced, the agent state it went through or the model it reported, a status change the
 * pause or the hand-off to a human already names). Hidden unless the reader asks for it.
 */
const BOOKKEEPING: Partial<Record<EventType, true>> = {
  "session.ended": true,
  "agent.state_changed": true,
  "agent.model_changed": true,
  "task.status_changed": true,
  "plugin.loaded": true,
};

/**
 * Events that change where the task stands: a stage change, a human needed or asked, a verdict,
 * an end or a reopening.
 */
const IMPORTANT: Partial<Record<EventType, true>> = {
  "task.stage_changed": true,
  "task.needs_human": true,
  "task.resolved": true,
  "task.overridden": true,
  "task.cancelled": true,
  "task.reopened": true,
  "decision.asked": true,
  "review.submitted": true,
};

/**
 * An effect of `task.override` (its stage change, pause, continuation, hand-off to a human or
 * cancellation): the `task.overridden` entry already says it, with the mode and the reason.
 */
export function isOverrideEffect(event: FactoryEvent): boolean {
  switch (event.type) {
    case "task.stage_changed":
    case "task.paused":
    case "task.continued":
    case "task.needs_human":
    case "task.cancelled":
      return event.data.override === true;
    default:
      return false;
  }
}

/** Bookkeeping and the effects of an override; see `BOOKKEEPING` and `isOverrideEffect`. */
export function isBookkeeping(event: FactoryEvent): boolean {
  return BOOKKEEPING[event.type] === true || isOverrideEffect(event);
}

export function isImportant(event: FactoryEvent): boolean {
  return IMPORTANT[event.type] === true;
}

/** One gate run as one line: its start, its finished checks in order, its verdict. */
export interface GateEntry {
  kind: "gate";
  runId: string;
  /** The newest event of the run, for its time and actor. */
  last: FactoryEvent;
  /** The number of checks the run has: as started, or as many as finished when the start is not loaded. */
  total: number;
  checks: FactoryEvent<"gate.check_finished">[];
  /** null while the run goes on. */
  green: boolean | null;
  failed: string[];
}

export interface EventEntry {
  kind: "event";
  event: FactoryEvent;
  important: boolean;
}

export type ActivityEntry = GateEntry | EventEntry;

/** The events of one stage pass, newest first, under a heading of the stage and review round. */
export interface ActivityGroup {
  key: string;
  /** The stage the task was in. */
  stage: string;
  /** The review round submitted in this pass, if any. */
  round: number | null;
  entries: ActivityEntry[];
  /** Bookkeeping events left out of `entries`. */
  hidden: number;
}

/** A group's heading: `Reviewing`, `Reviewing, round 2`. */
export function groupHeading(group: ActivityGroup, stageTitle: (id: string) => string): string {
  const title = stageTitle(group.stage);
  return group.round === null ? title : `${title}, round ${String(group.round)}`;
}

type GateEvent = FactoryEvent<"gate.started" | "gate.check_finished" | "gate.finished">;

function isGateEvent(event: FactoryEvent): event is GateEvent {
  return (
    event.type === "gate.started" ||
    event.type === "gate.check_finished" ||
    event.type === "gate.finished"
  );
}

/**
 * The stage the oldest loaded event happened in: the stage the oldest loaded stage change or
 * override left, else the stage the task was created in, else the stage it is in now.
 */
function firstStage(oldestFirst: readonly FactoryEvent[], current: string): string {
  for (const event of oldestFirst) {
    if (event.type === "task.stage_changed") return event.data.from;
    if (event.type === "task.overridden") return event.data.fromStage;
    if (event.type === "task.created") return event.data.stage;
  }
  return current;
}

/** The stage an event enters: a stage change, a reopening, an override. */
function enteredStage(event: FactoryEvent): string | null {
  switch (event.type) {
    case "task.stage_changed":
      return event.data.to;
    case "task.reopened":
      return event.data.stage;
    case "task.overridden":
      return event.data.stage;
    default:
      return null;
  }
}

/**
 * Groups a task's events (newest first) into stage passes, newest pass first. A stage change or a
 * reopening opens the pass of the stage it entered and is its first entry. An override opens the
 * pass of the stage it entered once, together with its own stage change, in either order. The
 * events of a gate run collapse into one entry at the place of the run's newest event.
 * Bookkeeping and the effects an override already names are left out unless `bookkeeping`.
 */
export function groupActivity(
  events: readonly FactoryEvent[],
  currentStage: string,
  bookkeeping: boolean,
): ActivityGroup[] {
  const oldestFirst = [...events].reverse();
  const groups: ActivityGroup[] = [];
  let group: ActivityGroup = {
    key: "first",
    stage: firstStage(oldestFirst, currentStage),
    round: null,
    entries: [],
    hidden: 0,
  };
  groups.push(group);
  const runs = new Map<string, GateEntry>();
  // A run is shown once, at the place of its newest loaded event.
  const newest = new Map<string, number>();
  for (const event of oldestFirst) {
    if (isGateEvent(event)) newest.set(event.data.runId, event.id);
  }
  for (const event of oldestFirst) {
    const stage = enteredStage(event);
    // An override and its stage change enter the stage once; an override within a stage opens nothing.
    const joins = event.type === "task.overridden" || isOverrideEffect(event);
    if (stage !== null && !(joins && stage === group.stage)) {
      group = { key: String(event.id), stage, round: null, entries: [], hidden: 0 };
      groups.push(group);
    }
    if (event.type === "review.submitted") {
      group.round = Math.max(group.round ?? 0, event.data.round);
    }
    if (isGateEvent(event)) {
      const runId = event.data.runId;
      let run = runs.get(runId);
      if (run === undefined) {
        run = { kind: "gate", runId, last: event, total: 0, checks: [], green: null, failed: [] };
        runs.set(runId, run);
      }
      run.last = event;
      if (event.type === "gate.started") run.total = event.data.checks.length;
      if (event.type === "gate.check_finished") {
        run.checks.push(event);
        run.total = Math.max(run.total, run.checks.length);
      }
      if (event.type === "gate.finished") {
        run.green = event.data.green;
        run.failed = event.data.failed;
      }
      if (newest.get(runId) === event.id) group.entries.push(run);
      continue;
    }
    if (!bookkeeping && isBookkeeping(event)) {
      group.hidden += 1;
      continue;
    }
    group.entries.push({ kind: "event", event, important: isImportant(event) });
  }
  const shown = groups.filter((each) => each.entries.length > 0 || each.hidden > 0);
  for (const each of shown) each.entries.reverse();
  return shown.reverse();
}

/** A gate run as one line: `Gate green, 4 checks`, `Gate red, 4 checks`, `Gate running, 2 of 4 checks`. */
export function gateLine(run: GateEntry): string {
  const total = run.total === 1 ? "1 check" : `${String(run.total)} checks`;
  if (run.green === null) return `Gate running, ${String(run.checks.length)} of ${total}`;
  return `Gate ${run.green ? "green" : "red"}, ${total}`;
}

/** The events loaded with `task.events` beyond the newest ones `task.get` returns. */
export interface OlderEvents {
  events: FactoryEvent[];
  /** What the last `task.events` answered; null until asked once. */
  hasMore: boolean | null;
}

export const NO_OLDER: OlderEvents = { events: [], hasMore: null };

/** The newest events and the older pages as one list, newest first, each event once. */
export function mergeEvents(
  latest: readonly FactoryEvent[],
  older: readonly FactoryEvent[],
): FactoryEvent[] {
  const byId = new Map<number, FactoryEvent>();
  for (const event of latest) byId.set(event.id, event);
  for (const event of older) if (!byId.has(event.id)) byId.set(event.id, event);
  return [...byId.values()].sort((a, b) => b.id - a.id);
}

/**
 * Whether older events exist: as the last page said, or before any page by comparing the task's
 * `eventCount` with the events it came with.
 */
export function hasOlder(older: OlderEvents, latestCount: number, eventCount: number): boolean {
  return older.hasMore ?? eventCount > latestCount;
}

/** The `before` cursor of the next page: the id of the oldest event shown. */
export function olderCursor(shown: readonly FactoryEvent[]): number | undefined {
  return shown.at(-1)?.id;
}

/** Adds a page answered by `task.events` to the older events. */
export function addPage(
  older: OlderEvents,
  page: { events: readonly FactoryEvent[]; hasMore: boolean },
): OlderEvents {
  return { events: mergeEvents(older.events, page.events), hasMore: page.hasMore };
}
