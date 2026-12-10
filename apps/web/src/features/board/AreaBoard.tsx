import type { Area, Board, Card, TaskSummary } from "@fctry/core";
import { useRef, useState, type ReactNode } from "react";
import { TextButton, cx, useScrollEdges } from "../../components/index.ts";
import { counted, useNow, type CardRenderer, type OnCardAction } from "../cards/index.ts";
import { NeedsYouList } from "../home/index.ts";
import { BoardColumn } from "./BoardColumn.tsx";
import { BoardFilter } from "./BoardFilter.tsx";
import { CancelledTasks } from "./CancelledTasks.tsx";
import { emptyColumnText } from "./emptyText.ts";
import { filterColumns } from "./filter.ts";
import { ProcessControl } from "./ProcessControl.tsx";
import { useFlip } from "./useFlip.ts";
import styles from "./AreaBoard.module.css";

const AREA_TITLES: Readonly<Record<Area, string>> = {
  review: "Review",
  refine: "Refine",
  build: "Build",
  maintain: "Maintain",
};

/** What an empty column says while the filter hides its cards. */
export const FILTERED_EMPTY = "No card here matches the filter.";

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
  /** The filter the board opens with (the `q` search param). */
  filter?: string;
  /** The filter text changed; the page keeps it in the URL. */
  onFilterChange?: (filter: string) => void;
  /** Cancelled tasks of the shown process, listed under `Cancelled (n)` below the board. */
  cancelled?: { tasks: readonly TaskSummary[]; limit: number };
}

/**
 * An area board: title and summary, `Needs you` for the area, the process control when the area
 * has several, the filter, and one column per stage of the effective process under a sticky strip
 * of column heads. While columns lie outside the sideways scrolling board, its edge fades and a
 * text button names how many. Cards cannot be dragged; a card that changes column slides to its
 * new place.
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
  filter: initialFilter = "",
  onFilterChange,
  cancelled,
}: AreaBoardProps) {
  const columnsRef = useRef<HTMLDivElement>(null);
  const headsRef = useRef<HTMLDivElement>(null);
  useFlip(columnsRef, board);
  const edges = useScrollEdges(columnsRef);
  const clock = useNow();
  const now = nowProp ?? clock;
  const [filter, setFilter] = useState(initialFilter);

  const showProject = board.projectId === null;
  const terminal = board.columns.find((column) => column.stage.terminal);
  const finishedWord = terminal === undefined ? "finished" : terminal.stage.title.toLowerCase();
  const { summary } = board;
  const stages = board.columns.map((column) => column.stage);
  const columns = filterColumns(board.columns, filter);
  const filtering = columns !== board.columns;
  const matches = columns.reduce((sum, column) => sum + column.cards.length, 0);
  const template = board.columns
    .map((column) =>
      column.stage.terminal
        ? "minmax(var(--terminal-min), 1.4fr)"
        : "minmax(var(--column-min), 1fr)",
    )
    .join(" ");

  function scrollColumns(direction: 1 | -1) {
    const element = columnsRef.current;
    if (element === null) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollBy({
      left: direction * element.clientWidth * 0.8,
      behavior: reduce ? "auto" : "smooth",
    });
  }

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

      <section className={styles.region} aria-labelledby="board-needs-you">
        <h2 id="board-needs-you" className="t-object">
          Needs you
        </h2>
        {board.needsYou.length === 0 ? <p className="t-meta">Nothing needs you.</p> : null}
        <NeedsYouList
          rows={board.needsYou}
          showProject={showProject}
          now={now}
          onAction={onAction}
          copyPrompt={copyPrompt}
        />
      </section>

      <div className={styles.stages}>
        {board.processes.length > 1 ? (
          <ProcessControl
            processes={board.processes}
            value={board.process}
            onChange={onProcessChange}
          />
        ) : null}

        <div className={styles.toolbar}>
          <BoardFilter
            value={filter}
            onChange={(value) => {
              setFilter(value);
              onFilterChange?.(value);
            }}
          />
          {filtering ? (
            <p className={styles.matches} role="status">
              {matches === 0
                ? `No card matches "${filter.trim()}".`
                : `${counted(matches, "card matches", "cards match")} the filter.`}
            </p>
          ) : null}
          {edges.before === 0 && edges.after === 0 ? null : (
            <p className={styles.more}>
              {edges.before === 0 ? null : (
                <TextButton
                  onClick={() => {
                    scrollColumns(-1);
                  }}
                >
                  {counted(edges.before, "earlier column", "earlier columns")}
                </TextButton>
              )}
              {edges.after === 0 ? null : (
                <TextButton
                  onClick={() => {
                    scrollColumns(1);
                  }}
                >
                  {counted(edges.after, "more column", "more columns")}
                </TextButton>
              )}
            </p>
          )}
        </div>

        <div
          className={styles.scroller}
          data-more-before={edges.before > 0 ? "" : undefined}
          data-more-after={edges.after > 0 ? "" : undefined}
        >
          <div
            ref={headsRef}
            className={cx(styles.track, styles.heads)}
            style={{ gridTemplateColumns: template }}
            aria-hidden="true"
          >
            {columns.map((column) => (
              <p key={column.stage.id} className={styles.head}>
                <span>{column.stage.title}</span>
                <span className={styles.count}>{column.cards.length}</span>
              </p>
            ))}
          </div>
          <div
            ref={columnsRef}
            className={cx(styles.track, styles.columns)}
            style={{ gridTemplateColumns: template }}
            aria-label={`${AREA_TITLES[board.area]} stages`}
            role="region"
            tabIndex={0}
            onScroll={(event) => {
              if (headsRef.current !== null) {
                headsRef.current.scrollLeft = event.currentTarget.scrollLeft;
              }
            }}
          >
            {columns.map((column, index) => (
              <BoardColumn
                key={column.stage.id}
                column={column}
                empty={filtering ? FILTERED_EMPTY : emptyColumnText(board.process, stages, index)}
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
      </div>

      {cancelled === undefined ? null : (
        <CancelledTasks
          tasks={cancelled.tasks}
          area={board.area}
          limit={cancelled.limit}
          now={now}
        />
      )}
    </div>
  );
}
