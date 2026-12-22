import { ageOf, formatHours } from "./format.ts";
import { AppLink, taskHref } from "./link.tsx";
import type { CardViewProps } from "./types.ts";
import styles from "./DoneRow.module.css";

/**
 * A finished task (`done`): a row, not a card. The finish age and the lead time stand on the id
 * line, the title below. The column head already says what happened, so the verb (`merged 3 h
 * ago`, `approved 1 d ago`) is for assistive technology only.
 */
export function DoneRow({ card, stage, area, now }: CardViewProps) {
  const finished = card.finishedAt ?? card.enteredStageAt;
  const leadTime = card.leadTimeHours === null ? null : `${formatHours(card.leadTimeHours)} lead`;
  return (
    <article className={styles.row}>
      <p className={styles.meta}>
        <span className="mono">{card.id}</span>
        <span>
          <span className="visually-hidden">{stage.title.toLowerCase()} </span>
          {ageOf(finished, now)} ago
        </span>
        {leadTime === null ? null : <span className={styles.lead}>{leadTime}</span>}
      </p>
      <AppLink href={taskHref(area, card.id)} className={styles.title} title={card.title}>
        {card.title}
      </AppLink>
    </article>
  );
}
