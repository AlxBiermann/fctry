import {
  stageOf,
  type EventCheck,
  type EventDataMap,
  type FactoryEvent,
  type Handover,
  type TaskDetail,
  type WorktreeChange,
} from "@fctry/core";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { cx, TextButton, textButtonClassName } from "../../components/index.ts";
import { errorText, rpc } from "../../lib/rpc.ts";
import { ActionError } from "../settings/AdminLayout.tsx";
import {
  addPage,
  gateLine,
  groupActivity,
  groupHeading,
  hasOlder,
  isOverrideEffect,
  mergeEvents,
  NO_OLDER,
  olderCursor,
  type EventEntry,
  type GateEntry,
  type OlderEvents,
} from "./activity.ts";
import { runDuration } from "./duration.ts";
import { ageOf, dateTime, statusWord } from "./format.ts";
import styles from "./ActivityTab.module.css";

export interface ActivityTabProps {
  task: TaskDetail;
  now: number;
  /** Reads the events before an event id; defaults to `task.events` on the daemon. */
  loadOlder?: LoadOlderEvents;
}

const CHECK_WORDS: Readonly<Record<EventCheck["status"], string>> = {
  pass: "passed",
  fail: "failed",
  skip: "was skipped",
  run: "is running",
  wait: "is waiting",
};

function Code({ children }: { children: ReactNode }) {
  return <span className="mono">{children}</span>;
}

const WORKTREE_WORDS: Readonly<Record<WorktreeChange["field"], string>> = {
  path: "worktree path",
  branch: "branch",
  baseRef: "base ref",
};

/** `task.updated`: the worktree fctry created, or the fields an update changed. */
function updatedSentence(data: EventDataMap["task.updated"]): ReactNode {
  const value = (field: WorktreeChange["field"]) =>
    data.worktree.find((change) => change.field === field)?.to ?? null;
  if (data.via === "created") {
    const branch = value("branch");
    const base = value("baseRef");
    return (
      <>
        Worktree created at <Code>{value("path") ?? ""}</Code>
        {branch === null ? null : (
          <>
            {" "}
            for <Code>{branch}</Code>
          </>
        )}
        {base === null ? null : (
          <>
            , measured against <Code>{base}</Code>
          </>
        )}
        .
      </>
    );
  }
  const others = data.fields.filter((field) => !field.startsWith("worktree."));
  return (
    <>
      {others.length === 0 ? null : `Changed the ${others.join(", ")}. `}
      {data.worktree.map((change) => (
        <span key={change.field}>
          Changed the {WORKTREE_WORDS[change.field]} from <Code>{change.from ?? "none"}</Code> to{" "}
          <Code>{change.to ?? "none"}</Code>.{" "}
        </span>
      ))}
    </>
  );
}

/**
 * `task.overridden`, the one entry of an override: where it took the task, whether it held the
 * automation (`move`) or went on with it (`continue`), and the reason once. An override from
 * before modes existed keeps its old sentence.
 */
function overrideSentence(
  data: EventDataMap["task.overridden"],
  stage: (id: string) => string,
): string {
  const from = `${stage(data.fromStage)} (${statusWord(data.fromStatus)})`;
  const to = `${stage(data.stage)} (${statusWord(data.status)})`;
  const reason = data.note === null ? "" : ` Reason: ${data.note}`;
  if (data.mode === undefined) return `Process overridden: ${from} → ${to}.${reason}`;
  const change =
    data.fromStage !== data.stage
      ? `Moved from ${from} to ${to}`
      : data.fromStatus !== data.status
        ? `Changed ${stage(data.stage)} from ${statusWord(data.fromStatus)} to ${statusWord(data.status)}`
        : null;
  if (data.mode === "continue") {
    // A held stage continued where it is.
    if (change === null) return `Continued ${to} by override.${reason}`;
    return `${change} by override, then continued.${reason}`;
  }
  const held = data.status === "active" ? " Automation is held." : "";
  return `${change ?? `Kept ${to}`} by override, move only.${held}${reason}`;
}

/** One event of a task as a sentence. */
export function eventSentence(event: FactoryEvent, task: TaskDetail): ReactNode {
  const stage = (id: string) => stageOf(task.process, id)?.title ?? id;
  switch (event.type) {
    case "task.created":
      return `Created in ${stage(event.data.stage)}.`;
    case "task.started":
      return `Started a ${event.data.role} session.`;
    case "task.stage_changed":
      if (event.data.override === true) {
        return `Moved from ${stage(event.data.from)} to ${stage(event.data.to)} by override.`;
      }
      return `Moved from ${stage(event.data.from)} to ${stage(event.data.to)}${event.data.forced ? " past its guards" : ""}.`;
    case "task.status_changed":
      return `Status changed from ${statusWord(event.data.from)} to ${statusWord(event.data.to)}.`;
    case "task.paused":
      // The override entry shows the handover an override left.
      return event.data.override === true ? "Paused by override." : "Paused and left a handover.";
    case "task.continued":
      if (event.data.override === true) return "Resumed by override.";
      if (event.data.sessionId === null) return "Continued the task without starting an agent.";
      return event.data.handoverId === null
        ? "Continued without a handover."
        : "Continued from the handover.";
    case "task.needs_human":
      return `Needs a human: ${event.data.reason}`;
    case "task.resolved": {
      const verbs = {
        retry: "Sent back to build",
        override: "Overridden and advanced",
        cancel: "Cancelled",
      };
      return event.data.note === null
        ? `${verbs[event.data.action]}.`
        : `${verbs[event.data.action]}: ${event.data.note}`;
    }
    case "task.overridden":
      return overrideSentence(event.data, stage);
    case "task.cancelled":
      // The override entry gives the reason.
      if (event.data.override === true) return "Cancelled by override.";
      return event.data.note === null ? "Cancelled." : `Cancelled: ${event.data.note}`;
    case "task.reopened":
      return `Reopened in ${stage(event.data.stage)}.`;
    case "task.note":
      return event.data.text;
    case "task.updated":
      return updatedSentence(event.data);
    case "spec.updated":
      return event.data.valid ? "Updated the spec." : "Updated the spec; it is not valid yet.";
    case "spec.frozen":
      return "Froze the proof criteria.";
    case "spec.criteria_changed":
      return `Changed the frozen proof criteria: ${event.data.reason}`;
    case "decision.added":
      return `Recorded ${event.data.kind === "adr" ? "an ADR" : `a ${event.data.kind}`}.`;
    case "decision.asked":
      return `Asked a question: ${event.data.question}`;
    case "decision.answered":
      return "Answered a question.";
    case "gate.started":
      return `Gate started with ${String(event.data.checks.length)} checks.`;
    case "gate.check_finished":
      return (
        <>
          Check <Code>{event.data.check.id}</Code> {CHECK_WORDS[event.data.check.status]}.
        </>
      );
    case "gate.finished":
      return (
        <>
          Gate finished:{" "}
          <Code>
            {event.data.green ? "gate: GREEN" : `gate: RED (${event.data.failed.join(", ")})`}
          </Code>
        </>
      );
    case "proof.recorded":
      return (
        <>
          Recorded a {event.data.kind} proof
          {event.data.criterionId === null ? null : (
            <>
              {" "}
              for <Code>{event.data.criterionId}</Code>
            </>
          )}
          {event.data.passed ? ", passed." : ", failed."}
        </>
      );
    case "proof.removed":
      return (
        <>
          Removed a {event.data.kind} proof
          {event.data.criterionId === null ? null : (
            <>
              {" "}
              of <Code>{event.data.criterionId}</Code>
            </>
          )}
          {event.data.reason === null ? "." : `: ${event.data.reason}`}
        </>
      );
    case "review.submitted":
      return (
        <>
          Review round {event.data.round}: <Code>{event.data.verdict}</Code>
        </>
      );
    case "finding.resolved":
      return (
        <>
          Answered <Code>{event.data.findingId}</Code> with <Code>{event.data.resolution}</Code>
        </>
      );
    case "feedback.added":
      return event.data.feedbackIds.length === 1
        ? "Added 1 feedback item."
        : `Added ${String(event.data.feedbackIds.length)} feedback items.`;
    case "pr.updated":
      return (
        <>
          Pull request <Code>#{event.data.number}</Code> is {event.data.state}
          {event.data.ci === null ? "." : `, checks ${event.data.ci}.`}
        </>
      );
    case "session.started":
      return `${event.data.agentLabel ?? "An agent"} started a ${event.data.role} session.`;
    case "session.ended":
      return `A session ended: ${event.data.reason}.`;
    case "agent.state_changed":
      return (
        <>
          Agent <Code>{event.data.name}</Code> is {event.data.to ?? "gone"}.
        </>
      );
    case "agent.model_changed":
      return (
        <>
          Agent <Code>{event.data.name}</Code> uses{" "}
          {event.data.model === null ? "its default model" : <Code>{event.data.model}</Code>}
          {event.data.effort === null ? "." : `, effort ${event.data.effort}.`}
        </>
      );
    case "plugin.loaded":
      return `Plugin ${event.data.pluginId} loaded.`;
    case "plugin.error":
      return `Plugin ${event.data.pluginId} failed: ${event.data.message}`;
    case "plugin.event":
      return (
        <>
          Plugin {event.data.pluginId} reported <Code>{event.data.name}</Code>.
        </>
      );
    case "correction.added":
      return `Recorded a correction of class ${event.data.class}.`;
    case "error.reported":
      return `Reported an error: ${event.data.message}`;
    case "project.added":
    case "project.removed":
      return `${event.type === "project.added" ? "Added" : "Removed"} project ${event.data.name}.`;
  }
}

function List({
  label,
  items,
  machine = false,
}: {
  label: string;
  items: readonly string[];
  machine?: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <div className={styles.part}>
      <h4 className={styles.label}>{label}</h4>
      <ul className={styles.items}>
        {items.map((item, index) => (
          <li key={index} className={machine ? "mono" : undefined}>
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A handover in full: summary, done, next, open questions, files and the worktree snapshot. */
export function HandoverBlock({ handover }: { handover: Handover }) {
  return (
    <article className={styles.handover} aria-label={`Handover by ${handover.by}`}>
      <p className={styles.summary}>{handover.body.summary}</p>
      <List label="Done" items={handover.body.done} />
      <List label="Next" items={handover.body.next} />
      <List label="Open questions" items={handover.body.openQuestions} />
      <List label="Files" items={handover.body.files} machine />
      {handover.git === null ? null : (
        <p className={styles.git}>
          {handover.git.branch === null ? null : <Code>{handover.git.branch}</Code>}
          <Code>{handover.git.head.slice(0, 12)}</Code>
          <span>{handover.git.dirty ? "uncommitted changes" : "clean worktree"}</span>
        </p>
      )}
      <p className={styles.meta}>
        {handover.consumedAt === null
          ? "Not picked up yet."
          : `Picked up ${dateTime(handover.consumedAt)}.`}
      </p>
    </article>
  );
}

export type LoadOlderEvents = (
  taskId: string,
  before: number,
  signal: AbortSignal,
) => Promise<{ events: FactoryEvent[]; hasMore: boolean }>;

/** Reads a page of older events from the daemon. */
export const DAEMON_OLDER_EVENTS: LoadOlderEvents = (taskId, before, signal) =>
  rpc("task.events", { id: taskId, before }, signal);

function Meta({ event, now }: { event: FactoryEvent; now: number }) {
  return (
    <p className={styles.meta}>
      <span>{event.actor}</span>
      <time dateTime={event.ts} title={dateTime(event.ts)}>
        {ageOf(event.ts, now)} ago
      </time>
    </p>
  );
}

/** A gate run as one line, its checks behind `Show checks`. */
function GateRow({ run, now }: { run: GateEntry; now: number }) {
  const [open, setOpen] = useState(false);
  return (
    <li className={styles.event}>
      <details
        open={open}
        onToggle={(event) => {
          setOpen(event.currentTarget.open);
        }}
      >
        <summary className={styles.gateSummary}>
          <span className={styles.sentence}>
            {gateLine(run)}
            {run.failed.length === 0 ? (
              "."
            ) : (
              <>
                , failed: <Code>{run.failed.join(", ")}</Code>
              </>
            )}
          </span>
          {run.checks.length === 0 ? null : (
            <span className={cx(textButtonClassName, styles.toggle)}>
              {open ? "Hide checks" : "Show checks"}
            </span>
          )}
        </summary>
        {run.checks.length === 0 ? null : (
          <ul role="list" aria-label="Checks" className={styles.checks}>
            {run.checks.map((event) => (
              <li key={event.id} className={styles.check}>
                <span>
                  Check <Code>{event.data.check.id}</Code> {CHECK_WORDS[event.data.check.status]}.
                </span>
                <span className={styles.duration}>
                  {event.data.check.durationMs === null
                    ? null
                    : runDuration(event.data.check.durationMs)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </details>
      <Meta event={run.last} now={now} />
    </li>
  );
}

function EventRow({
  entry,
  task,
  handover,
  now,
}: {
  entry: EventEntry;
  task: TaskDetail;
  handover: Handover | undefined;
  now: number;
}) {
  return (
    <li className={styles.event}>
      <p className={styles.sentence} data-important={entry.important || undefined}>
        {eventSentence(entry.event, task)}
      </p>
      <Meta event={entry.event} now={now} />
      {handover === undefined ? null : <HandoverBlock handover={handover} />}
    </li>
  );
}

/** The older events read for one task, and the state of the page being read. */
interface Paging {
  taskId: string;
  older: OlderEvents;
  loading: boolean;
  error: string | null;
}

function idle(taskId: string): Paging {
  return { taskId, older: NO_OLDER, loading: false, error: null };
}

/**
 * The task's events newest first, grouped by stage pass under the stage and review round, a gate
 * run as one line, session bookkeeping behind a switch, handovers in full. `task.get` brings the
 * newest events; `Show older` reads the ones before them page by page.
 */
export function ActivityTab({ task, now, loadOlder = DAEMON_OLDER_EVENTS }: ActivityTabProps) {
  const [paging, setPaging] = useState<Paging>(() => idle(task.id));
  const [bookkeeping, setBookkeeping] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const switchId = useId();
  // Pages read for another task do not belong to this one.
  const { older, loading, error } = paging.taskId === task.id ? paging : idle(task.id);

  useEffect(() => () => pending.current?.abort(), [task.id]);

  const events = useMemo(() => mergeEvents(task.events, older.events), [task.events, older]);
  const groups = useMemo(() => {
    // `task.start` writes `task.started` and `session.started`; the session sentence names the agent.
    const sessionStarts = new Set(
      events.flatMap((event) => (event.type === "session.started" ? [event.data.sessionId] : [])),
    );
    const shown = events.filter(
      (event) => !(event.type === "task.started" && sessionStarts.has(event.data.sessionId)),
    );
    return groupActivity(shown, task.stage, bookkeeping);
  }, [events, task.stage, bookkeeping]);
  const more = hasOlder(older, task.events.length, task.eventCount);

  if (events.length === 0 && task.handovers.length === 0) {
    return <p className={styles.quiet}>Nothing has happened on this task yet.</p>;
  }

  const showOlder = () => {
    const before = olderCursor(events);
    if (before === undefined) return;
    const controller = new AbortController();
    pending.current = controller;
    const taskId = task.id;
    setPaging({ taskId, older, loading: true, error: null });
    loadOlder(taskId, before, controller.signal).then(
      (page) => {
        setPaging({ taskId, older: addPage(older, page), loading: false, error: null });
      },
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        setPaging({ taskId, older, loading: false, error: errorText(failure) });
      },
    );
  };

  const byId = new Map(task.handovers.map((handover) => [handover.id, handover]));
  const shownHandovers = new Set<string>();
  const stageTitle = (id: string) => stageOf(task.process, id)?.title ?? id;
  return (
    <div className={styles.activity}>
      <div className={styles.filter}>
        <input
          id={switchId}
          type="checkbox"
          checked={bookkeeping}
          onChange={(event) => {
            setBookkeeping(event.currentTarget.checked);
          }}
        />
        <label htmlFor={switchId}>Show session bookkeeping</label>
      </div>
      {groups.map((group) => (
        <section
          key={group.key}
          aria-labelledby={`${switchId}-${group.key}`}
          className={styles.group}
        >
          <h2 id={`${switchId}-${group.key}`} className={styles.groupHeading}>
            {groupHeading(group, stageTitle)}
          </h2>
          {group.entries.length === 0 ? (
            <p className={styles.quiet}>Only session bookkeeping.</p>
          ) : (
            <ol role="list" className={styles.events}>
              {group.entries.map((entry) => {
                if (entry.kind === "gate") {
                  return <GateRow key={`gate:${entry.runId}`} run={entry} now={now} />;
                }
                const event = entry.event;
                const handover = byId.get(handoverOf(event) ?? "");
                if (handover !== undefined) shownHandovers.add(handover.id);
                return (
                  <EventRow
                    key={event.id}
                    entry={entry}
                    task={task}
                    handover={handover}
                    now={now}
                  />
                );
              })}
            </ol>
          )}
        </section>
      ))}
      {more || error !== null ? (
        <div className={styles.older}>
          {loading ? (
            <p className={styles.quiet}>Loading older events.</p>
          ) : (
            <TextButton onClick={showOlder}>Show older</TextButton>
          )}
          <ActionError message={error} />
        </div>
      ) : null}
      <UnmatchedHandovers handovers={task.handovers.filter((h) => !shownHandovers.has(h.id))} />
    </div>
  );
}

/**
 * The handover shown under an event: the one a pause left, or the one an override left. A pause
 * an override made leaves its handover to the override entry, so it is shown once.
 */
function handoverOf(event: FactoryEvent): string | null {
  if (event.type === "task.paused" && !isOverrideEffect(event)) return event.data.handoverId;
  if (event.type === "task.overridden") return event.data.handoverId ?? null;
  return null;
}

function UnmatchedHandovers({ handovers }: { handovers: readonly Handover[] }) {
  if (handovers.length === 0) return null;
  return (
    <section aria-labelledby="handovers" className={styles.more}>
      <h2 id="handovers" className={styles.heading}>
        Handovers
      </h2>
      {handovers.map((handover) => (
        <HandoverBlock key={handover.id} handover={handover} />
      ))}
    </section>
  );
}
