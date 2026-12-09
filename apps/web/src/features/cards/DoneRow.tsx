import { ageOf, formatHours } from "./format.ts";
import { AppLink, taskHref } from "./link.tsx";
import type { CardViewProps } from "./types.ts";
import styles from "./DoneRow.module.css";

/**
 * A finished task (`done`): a single-line row, not a card. The verb is the terminal stage's
 * title (`merged 3 h ago`, `approved 1 d ago`).
 */
export function DoneRow({ card, stage, area, now }: CardViewProps) {
  const finished = card.finishedAt ?? card.enteredStageAt;
  const leadTime =
    card.leadTimeHours === null ? null : `lead time ${formatHours(card.leadTimeHours)}`;
  return (
    <article className={styles.row}>
      <span className="mono">{card.id}</span>
      <AppLink
        href={taskHref(area, card.id)}
        className={styles.title}
        title={leadTime === null ? card.title : `${card.title}, ${leadTime}`}
      >
        {card.title}
      </AppLink>
      <span className={styles.meta}>
        <span>
          {stage.title.toLowerCase()} {ageOf(finished, now)} ago
        </span>
        {leadTime === null ? null : <span className={styles.lead}>{leadTime}</span>}
      </span>
    </article>
  );
}
