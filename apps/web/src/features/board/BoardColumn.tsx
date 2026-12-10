import type { BoardColumn as Column, Card } from "@fctry/core";
import { useId, useState, type ReactNode } from "react";
import { TextButton, cx } from "../../components/index.ts";
import { rendererFor, type CardRenderer, type OnCardAction } from "../cards/index.ts";
import { emptyColumnText } from "./emptyText.ts";
import styles from "./BoardColumn.module.css";

/** A terminal column shows this many rows until `Show all`. */
export const TERMINAL_ROWS = 20;

export interface BoardColumnProps {
  column: Column;
  process: string;
  area: string;
  showProject: boolean;
  now: number;
  renderers?: Readonly<Record<string, CardRenderer>> | undefined;
  onAction?: OnCardAction | undefined;
  copyPrompt?: boolean | undefined;
  launch?: ((card: Card) => ReactNode) | undefined;
}

/** One stage of a board: header with title and count, then its cards (or rows when terminal). */
export function BoardColumn({
  column,
  process,
  area,
  showProject,
  now,
  renderers,
  onAction,
  copyPrompt,
  launch,
}: BoardColumnProps) {
  const [showAll, setShowAll] = useState(false);
  const { stage, cards } = column;
  const headingId = useId();
  const shown = stage.terminal && !showAll ? cards.slice(0, TERMINAL_ROWS) : cards;

  return (
    <section className={styles.column} aria-labelledby={headingId}>
      <h2 id={headingId} className={styles.header}>
        <span>{stage.title}</span>
        <span className={styles.count}>{cards.length}</span>
      </h2>
      {cards.length === 0 ? (
        <p className={styles.empty}>{emptyColumnText(process, stage)}</p>
      ) : (
        <ul role="list" className={cx(styles.list, stage.terminal && styles.rows)}>
          {shown.map((card) => {
            const Renderer = rendererFor(card.card, renderers);
            const slot = launch?.(card);
            return (
              <li key={card.id} data-flip-id={card.id} data-flip-column={stage.id}>
                <Renderer
                  card={card}
                  stage={stage}
                  area={area}
                  showProject={showProject}
                  now={now}
                  onAction={onAction}
                  copyPrompt={copyPrompt}
                  {...(slot === undefined || slot === null ? {} : { launch: slot })}
                />
              </li>
            );
          })}
        </ul>
      )}
      {stage.terminal && cards.length > TERMINAL_ROWS && !showAll ? (
        <p>
          <TextButton
            onClick={() => {
              setShowAll(true);
            }}
          >
            Show all
          </TextButton>
        </p>
      ) : null}
    </section>
  );
}
