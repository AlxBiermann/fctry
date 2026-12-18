import type { ReactNode } from "react";
import { Card as CardBase, TextButton } from "../../components/index.ts";
import { AgentMark } from "../agents/AgentMark.tsx";
import { ACTIVITY_WORDS, cardActivity, roleLine, roleName } from "../agents/runs.ts";
import { CopyPrompt } from "./CopyPrompt.tsx";
import { ageOf, formatDuration, truncate } from "./format.ts";
import { AppLink, cardActivityLink, taskHref } from "./link.tsx";
import type { CardViewProps } from "./types.ts";
import styles from "./CardFrame.module.css";

type CardFrameProps = CardViewProps & { children?: ReactNode };

/** One target for the status, the agent and its output, separate from the task title. */
function agentPanel({ card, stage, area, now }: CardViewProps): ReactNode {
  const activity = cardActivity(card, stage.driver);
  if (activity === null) {
    return card.status === "needs_human" ? (
      <strong className={styles.hold}>Needs you</strong>
    ) : null;
  }
  if (activity === "detached") {
    return card.stale ? null : <p className="t-meta">{ACTIVITY_WORDS.detached}</p>;
  }

  const link = cardActivityLink(card, area);
  const agent = card.agent;
  const managed = agent?.runId !== undefined;
  const since = managed ? agent.run?.since : undefined;
  const elapsed = since === undefined ? null : now - Date.parse(since);
  const waiting = activity === "blocked" || activity === "approval";
  const name =
    agent === null || (agent.run && !managed)
      ? roleName(card.agentRole ?? "worker")
      : agent.run
        ? roleLine(agent.run)
        : agent.label === agent.harness
          ? agent.label
          : `${agent.label}, ${agent.harness}`;
  return (
    <AppLink href={link.href} className={styles.activity}>
      <span className={styles.state} data-working={activity === "working" ? "" : undefined}>
        <strong className={waiting ? styles.hold : undefined}>
          <AgentMark activity={activity} />
          {ACTIVITY_WORDS[activity]}
        </strong>
        {elapsed === null ? null : (
          <time dateTime={since}>
            <span className="visually-hidden">for </span>
            {elapsed < 60_000 ? "<1 min" : formatDuration(elapsed)}
          </time>
        )}
      </span>
      <span>{name}</span>
      {waiting ? (
        <span className={styles.request}>
          {card.attention?.source === "blocked"
            ? truncate(card.attention.reason, 80)
            : "Agent is waiting for input"}
        </span>
      ) : null}
      <span className={styles.open}>
        {link.action}
        <span className="visually-hidden"> for {card.id}</span>
      </span>
    </AppLink>
  );
}

/**
 * The anatomy every card shares: id line (project right-aligned for `All projects`), the title
 * linking to the detail page, the template's lines, the launch slot, and the state footers. A
 * card under `Needs you` gets the hold bar; its reason is not repeated on the card, the board's
 * `Needs you` list states it. A blocked card keeps the request next to its agent controls.
 */
export function CardFrame(props: CardFrameProps) {
  const { card, area, showProject, now, onAction, copyPrompt, launch, children } = props;
  const footers: ReactNode[] = [];
  const activity = agentPanel(props);
  const resume = card.agentRole !== undefined || card.stale;
  const continueTask = (
    <span className={styles.footerActions}>
      {resume && copyPrompt === true ? (
        <CopyPrompt taskId={card.id} launcher="continue" onAction={onAction} />
      ) : null}
      <TextButton
        onClick={() =>
          onAction?.(card.id, {
            type: "continue",
            paused: card.status === "paused",
            stage: card.stage,
          })
        }
      >
        {resume ? "Resume agent" : "Continue task"}
      </TextButton>
    </span>
  );
  if (card.paused !== null || card.status === "paused") {
    footers.push(
      <p key="paused" className={styles.footerRow}>
        <span>{card.paused === null ? "Paused" : `Paused ${ageOf(card.paused.at, now)} ago`}</span>
        {card.status === "paused" ? continueTask : null}
      </p>,
    );
    if (card.paused?.summary.trim()) {
      footers.push(<p key="summary">{truncate(card.paused.summary, 80)}</p>);
    }
  }
  if (card.stale) {
    footers.push(
      <p key="stale" className={styles.footerRow}>
        <span>{ACTIVITY_WORDS.detached}</span>
        {continueTask}
      </p>,
    );
  }

  return (
    <CardBase
      id={card.id}
      {...(showProject ? { project: card.projectName } : {})}
      title={<AppLink href={taskHref(area, card.id)}>{card.title}</AppLink>}
      attention={card.attention !== null}
      footer={footers.length === 0 ? undefined : footers}
    >
      {children === undefined && launch === undefined && !activity ? undefined : (
        <>
          {activity}
          {children}
          {launch === undefined ? null : <div className={styles.launch}>{launch}</div>}
        </>
      )}
    </CardBase>
  );
}
