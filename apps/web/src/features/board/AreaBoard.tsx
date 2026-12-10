import type { Area, Board, Card } from "@fctry/core";
import { useRef, type ReactNode } from "react";
import { counted, useNow, type CardRenderer, type OnCardAction } from "../cards/index.ts";
import { NeedsYouList } from "../home/index.ts";
import { BoardColumn } from "./BoardColumn.tsx";
import { ProcessControl } from "./ProcessControl.tsx";
import { useFlip } from "./useFlip.ts";
import styles from "./AreaBoard.module.css";

const AREA_TITLES: Readonly<Record<Area, string>> = {
  review: "Review",
  refine: "Refine",
  build: "Build",
  maintain: "Maintain",
};

export interface AreaBoardProps {
  /** The `board.get` read model. */
  board: Board;
  /** Clock for ages, as epoch milliseconds. */
  now?: number;
  /** Page actions, top right (the view's one primary action). */
  actions?: ReactNode;
  /** A card's text button or a `Continue task` was pressed. */
  onAction?: OnCardAction;
  /** herdr is on: `Start` and `Continue task` come with `Copy prompt`. */
  copyPrompt?: boolean;
  /** Another process of the area was chosen in the process switch. */
  onProcessChange?: (ref: string) => void;
  /** Card renderers by `card` id; defaults to the built-in templates plus registered plugin cards. */
  renderers?: Readonly<Record<string, CardRenderer>>;
  /** Launch controls for a card, placed in its `launch` slot. */
  launch?: (card: Card) => ReactNode;
}

/**
 * An area board: title and summary, `Needs you` for the area, the process control when the area
 * has several, and one column per stage of the effective process. Cards cannot be dragged; a card
 * that changes column slides to its new place.
 */
export function AreaBoard({
  board,
  now: nowProp,
  actions,
  onAction,
  copyPrompt,
  onProcessChange,
  renderers,
  launch,
}: AreaBoardProps) {
  const columnsRef = useRef<HTMLDivElement>(null);
  useFlip(columnsRef, board);
  const clock = useNow();
  const now = nowProp ?? clock;

  const showProject = board.projectId === null;
  const terminal = board.columns.find((column) => column.stage.terminal);
  const finishedWord = terminal === undefined ? "finished" : terminal.stage.title.toLowerCase();
  const { summary } = board;
  const template = board.columns
    .map((column) =>
      column.stage.terminal
        ? "minmax(var(--terminal-min), 1.8fr)"
        : "minmax(var(--column-min), 1fr)",
    )
    .join(" ");

  return (
    <div className={styles.board}>
      <header className={styles.header}>
        <div className={styles.titleRow}>
          <h1 className="t-view">{AREA_TITLES[board.area]}</h1>
          {actions === undefined ? null : <div className={styles.actions}>{actions}</div>}
        </div>
        <p className={styles.summary}>
          <span>{counted(summary.needsYou, "needs you", "need you")}</span>
          <span>{summary.inFlight} in flight</span>
          <span>
            {summary.finishedLast7Days} {finishedWord} in 7 days
          </span>
        </p>
      </header>

      {board.needsYou.length === 0 ? null : (
        <section className={styles.region} aria-labelledby="board-needs-you">
          <h2 id="board-needs-you" className="t-object">
            Needs you
          </h2>
          <NeedsYouList
            rows={board.needsYou}
            showProject={showProject}
            now={now}
            onAction={onAction}
            copyPrompt={copyPrompt}
          />
        </section>
      )}

      {board.processes.length > 1 ? (
        <ProcessControl
          processes={board.processes}
          value={board.process}
          onChange={onProcessChange}
        />
      ) : null}

      <div
        ref={columnsRef}
        className={styles.columns}
        style={{ gridTemplateColumns: template }}
        aria-label={`${AREA_TITLES[board.area]} stages`}
        role="region"
        tabIndex={0}
      >
        {board.columns.map((column) => (
          <BoardColumn
            key={column.stage.id}
            column={column}
            process={board.process}
            area={board.area}
            showProject={showProject}
            now={now}
            renderers={renderers}
            onAction={onAction}
            copyPrompt={copyPrompt}
            launch={launch}
          />
        ))}
      </div>
    </div>
  );
}
