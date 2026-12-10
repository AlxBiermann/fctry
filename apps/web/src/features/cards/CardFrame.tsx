import type { ReactNode } from "react";
import { Card as CardBase, TextButton } from "../../components/index.ts";
import { CopyPrompt } from "./CopyPrompt.tsx";
import { ageOf, truncate } from "./format.ts";
import { AppLink, taskHref } from "./link.tsx";
import type { CardViewProps } from "./types.ts";
import styles from "./CardFrame.module.css";

type CardFrameProps = Omit<CardViewProps, "stage"> & { children?: ReactNode };

/**
 * The anatomy every card shares: id line (project right-aligned for `All projects`), the title
 * linking to the detail page, the template's lines, the launch slot, and the state footers.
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
  if (card.status === "needs_human" && card.needsHumanReason !== null) {
    footers.push(<p key="needs">Needs you: {card.needsHumanReason}</p>);
  }
  if (card.paused !== null) {
    footers.push(
      <p key="paused">Paused {ageOf(card.paused.at, now)} ago</p>,
      <p key="summary">{truncate(card.paused.summary, 80)}</p>,
    );
  }
  if (card.agent?.state === "blocked") {
    footers.push(<p key="blocked">Agent is waiting for input</p>);
  }
  if (card.stale) {
    footers.push(
      <p key="stale" className={styles.footerRow}>
        <span>No agent attached</span>
        <span className={styles.footerActions}>
          {copyPrompt === true ? (
            <CopyPrompt taskId={card.id} launcher="continue" onAction={onAction} />
          ) : null}
          <TextButton onClick={() => onAction?.(card.id, { type: "continue" })}>
            Continue task
          </TextButton>
        </span>
      </p>,
    );
  }

  return (
    <CardBase
      id={card.id}
      {...(showProject ? { project: card.projectName } : {})}
      title={<AppLink href={taskHref(area, card.id)}>{card.title}</AppLink>}
      attention={card.status === "needs_human"}
      footer={footers.length === 0 ? undefined : footers}
    >
      {children === undefined && launch === undefined ? undefined : (
        <>
          {children}
          {launch === undefined ? null : <div className={styles.launch}>{launch}</div>}
        </>
      )}
    </CardBase>
  );
}
