import type { ReactNode } from "react";
import { Card as CardBase, TextButton } from "../../components/index.ts";
import { cardActivity, roleLine, roleName } from "../agents/runs.ts";
import { CopyPrompt } from "./CopyPrompt.tsx";
import { ageOf, truncate } from "./format.ts";
import { AppLink, taskHref } from "./link.tsx";
import type { CardViewProps } from "./types.ts";
import styles from "./CardFrame.module.css";

type CardFrameProps = Omit<CardViewProps, "stage"> & { children?: ReactNode };

/**
 * The anatomy every card shares: id line (project right-aligned for `All projects`), the title
 * linking to the detail page, the template's lines, the launch slot, and the state footers. A
 * card under `Needs you` gets the hold bar; its reason is not repeated on the card, the board's
 * `Needs you` list states it. A blocked card keeps the request next to its agent controls.
 */
export function CardFrame({
  card,
  area,
  showProject,
  now,
  onAction,
  copyPrompt,
  launch,
  children,
}: CardFrameProps) {
  const footers: ReactNode[] = [];
  const activity = cardActivity(card);
  const agent = card.agent;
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
  if (card.agent?.state === "blocked") {
    footers.push(
      <p key="blocked">
        {card.attention?.source === "blocked"
          ? card.attention.reason
          : "Agent is waiting for input"}
      </p>,
    );
  }
  if (card.stale) {
    footers.push(
      <p key="stale" className={styles.footerRow}>
        <span>No agent attached</span>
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
          {activity ? (
            <p className={styles.activity}>
              <strong className={activity === "Working" ? styles.working : undefined}>
                {activity}
              </strong>
              <span>
                {agent?.run
                  ? roleLine(agent.run)
                  : !agent
                    ? roleName(card.agentRole ?? "worker")
                    : agent.label === agent.harness
                      ? agent.label
                      : `${agent.label}, ${agent.harness}`}
              </span>
            </p>
          ) : null}
          {children}
          {launch === undefined ? null : <div className={styles.launch}>{launch}</div>}
        </>
      )}
    </CardBase>
  );
}
