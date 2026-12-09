import { stageOf, type FactoryEvent, type Handover, type TaskDetail } from "@fctry/core";
import type { ReactNode } from "react";
import { ageOf, dateTime, statusWord } from "./format.ts";
import styles from "./ActivityTab.module.css";

export interface ActivityTabProps {
  task: TaskDetail;
  now: number;
}

function Code({ children }: { children: ReactNode }) {
  return <span className="mono">{children}</span>;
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
      return `Moved from ${stage(event.data.from)} to ${stage(event.data.to)}${event.data.forced ? " past its guards" : ""}.`;
    case "task.status_changed":
      return `Status changed from ${statusWord(event.data.from)} to ${statusWord(event.data.to)}.`;
    case "task.paused":
      return "Paused and left a handover.";
    case "task.continued":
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
    case "task.cancelled":
      return event.data.note === null ? "Cancelled." : `Cancelled: ${event.data.note}`;
    case "task.note":
      return event.data.text;
    case "spec.updated":
      return event.data.valid ? "Updated the spec." : "Updated the spec; it is not valid yet.";
    case "spec.frozen":
      return "Froze the proof criteria.";
    case "spec.criteria_changed":
      return `Changed the frozen proof criteria: ${event.data.reason}`;
    case "decision.added":
      return `Recorded ${event.data.kind === "adr" ? "an ADR" : `a ${event.data.kind}`}.`;
    case "gate.started":
      return `Gate started with ${String(event.data.checks.length)} checks.`;
    case "gate.check_finished": {
      const words = {
        pass: "passed",
        fail: "failed",
        skip: "was skipped",
        run: "is running",
        wait: "is waiting",
      };
      return (
        <>
          Check <Code>{event.data.check.id}</Code> {words[event.data.check.status]}.
        </>
      );
    }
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
    case "plugin.loaded":
      return `Plugin ${event.data.pluginId} loaded.`;
    case "plugin.error":
      return `Plugin ${event.data.pluginId} failed: ${event.data.message}`;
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

/** The task's events newest first as sentences with actor and time; handovers in full. */
export function ActivityTab({ task, now }: ActivityTabProps) {
  const byId = new Map(task.handovers.map((handover) => [handover.id, handover]));
  const shown = new Set<string>();
  if (task.events.length === 0 && task.handovers.length === 0) {
    return <p className={styles.quiet}>Nothing has happened on this task yet.</p>;
  }
  // `task.start` writes `task.started` and `session.started`; the session sentence names the agent.
  const sessionStarts = new Set(
    task.events.flatMap((event) =>
      event.type === "session.started" ? [event.data.sessionId] : [],
    ),
  );
  const shownEvents = task.events.filter(
    (event) => !(event.type === "task.started" && sessionStarts.has(event.data.sessionId)),
  );
  const rows = shownEvents.map((event) => {
    const handover = event.type === "task.paused" ? byId.get(event.data.handoverId) : undefined;
    if (handover !== undefined) shown.add(handover.id);
    return (
      <li key={event.id} className={styles.event}>
        <p className={styles.sentence}>{eventSentence(event, task)}</p>
        <p className={styles.meta}>
          <span>{event.actor}</span>
          <time dateTime={event.ts} title={dateTime(event.ts)}>
            {ageOf(event.ts, now)} ago
          </time>
        </p>
        {handover === undefined ? null : <HandoverBlock handover={handover} />}
      </li>
    );
  });
  const unmatched = task.handovers.filter((handover) => !shown.has(handover.id));
  return (
    <div className={styles.activity}>
      <ol role="list" aria-label="Activity" className={styles.events}>
        {rows}
      </ol>
      {unmatched.length === 0 ? null : (
        <section aria-labelledby="handovers" className={styles.more}>
          <h2 id="handovers" className={styles.heading}>
            Handovers
          </h2>
          {unmatched.map((handover) => (
            <HandoverBlock key={handover.id} handover={handover} />
          ))}
        </section>
      )}
    </div>
  );
}
