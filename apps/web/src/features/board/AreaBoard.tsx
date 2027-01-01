import type { Area, Board, Card, TaskSummary } from "@fctry/core";
import { useRef, useState, type ReactNode } from "react";
import { TextButton, cx, useScrollEdges } from "../../components/index.ts";
import {
  MAINTAIN_PROCESS,
  counted,
  useNow,
  type CardRenderer,
  type OnCardAction,
} from "../cards/index.ts";
import { cardActivity } from "../agents/runs.ts";
import { AppLink, cardActivityLink } from "../cards/link.tsx";
import { NeedsYouList } from "../home/index.ts";
import { usePluginRuntimes } from "../plugin-ui/context.tsx";
import { BoardColumn } from "./BoardColumn.tsx";
import { BoardFilter } from "./BoardFilter.tsx";
import { CancelledTasks } from "./CancelledTasks.tsx";
import { DependencyGroups } from "./DependencyGroups.tsx";
import { emptyColumnText } from "./emptyText.ts";
import { filterColumns } from "./filter.ts";
import { MaintainControls, MERGEABLE_RULE } from "./MaintainControls.tsx";
import { groupByDependency, mergeableColumns, type BoardGrouping } from "./maintain.ts";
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

/** What the count says while `Mergeable only` is on, for `matches` updates and the search `query`. */
function mergeableText(matches: number, query: string): string {
  if (query === "") {
    return matches === 0
      ? "No update is mergeable right now."
      : `${counted(matches, "update is", "updates are")} mergeable: ${MERGEABLE_RULE}.`;
  }
  return matches === 0
    ? `No mergeable update matches "${query}".`
    : `${counted(matches, "mergeable update matches", "mergeable updates match")} the filter.`;
}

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
  /** Maintain: show only mergeable updates when set in the URL. */
  mergeableOnly?: boolean;
  /** `Mergeable only` was switched; the page keeps it in the URL. */
  onMergeableOnlyChange?: (on: boolean) => void;
  /** Maintain: group by stage or dependency when set in the URL. */
  grouping?: BoardGrouping;
  /** `Group by` changed; the page keeps it in the URL. */
  onGroupingChange?: (grouping: BoardGrouping) => void;
  /** Cancelled tasks of the shown process, listed under `Cancelled (n)` below the board. */
  cancelled?: { tasks: readonly TaskSummary[]; limit: number };
}

/**
 * An area board: title and summary, `Needs you` for the area, the process control when the area
 * has several, the filter, and one column per stage of the effective process under a sticky strip
 * of column heads. While columns lie outside the sideways scrolling board, its edge fades and a
 * text button names how many. Cards cannot be dragged; a card that changes column slides to its
 * new place. The Maintain process adds `Mergeable only`, which narrows the board, `Needs you`
 * and the cancelled list to updates that can be merged as they are, and `Group by` dependency,
 * which lays the open updates out by ecosystem and package across projects and stages.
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
  mergeableOnly: urlMergeable,
  onMergeableOnlyChange,
  grouping: urlGrouping,
  onGroupingChange,
  cancelled,
}: AreaBoardProps) {
  const columnsRef = useRef<HTMLDivElement>(null);
  const headsRef = useRef<HTMLDivElement>(null);
  useFlip(columnsRef, board);
  const edges = useScrollEdges(columnsRef);
  const clock = useNow();
  const now = nowProp ?? clock;
  const [filter, setFilter] = useState(initialFilter);
  const [localMergeable, setMergeableOnly] = useState(false);
  const [localGrouping, setGrouping] = useState<BoardGrouping>("stage");
  const mergeableOnly = urlMergeable ?? localMergeable;
  const grouping = urlGrouping ?? localGrouping;

  const maintain = board.process === MAINTAIN_PROCESS;
  const onlyMergeable = maintain && mergeableOnly;
  const byDependency = maintain && grouping === "dependency";
  const showProject = board.projectId === null;
  const terminal = board.columns.find((column) => column.stage.terminal);
  const finishedWord = terminal === undefined ? "finished" : terminal.stage.title.toLowerCase();
  const { summary } = board;
  const stages = board.columns.map((column) => column.stage);
  const runtimes = usePluginRuntimes(board.projectId ?? undefined);
  const searched = filterColumns(board.columns, filter, runtimes);
  const columns = onlyMergeable ? mergeableColumns(searched) : searched;
  const filtering = columns !== board.columns;
  const working: ReactNode[] = [];
  for (const { stage, cards } of columns) {
    if (stage.terminal) continue;
    for (const card of cards) {
      if (cardActivity(card, stage.driver) !== "working") continue;
      const link = cardActivityLink(card, board.area);
      working.push(
        <AppLink
          key={card.id}
          href={link.href}
          title={`${link.action}: ${card.projectName}, ${stage.title}: ${card.title}`}
        >
          <span className="mono">{card.id}</span>
          <span className={styles.workingTitle}>{card.title}</span>
          <span className={styles.destination}>{link.destination}</span>
        </AppLink>,
      );
    }
  }
  // Grouped by dependency, the open updates show; merged ones stay in their column.
  const grouped = byDependency
    ? columns.flatMap((column) => (column.stage.terminal ? [] : column.cards))
    : null;
  const matches =
    grouped?.length ?? columns.reduce((count, column) => count + column.cards.length, 0);
  const query = filter.trim();
  const mergeableIds = onlyMergeable
    ? new Set(columns.flatMap((column) => column.cards.map((card) => card.id)))
    : null;
  const needsYou =
    mergeableIds === null
      ? board.needsYou
      : board.needsYou.filter((row) => mergeableIds.has(row.taskId));
  const hiddenNeedsYou = board.needsYou.length - needsYou.length;
  const template = `repeat(${String(board.columns.length)}, minmax(var(--column-min), 1fr))`;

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
        {working.length > 0 ? (
          <nav className={styles.working} aria-label="Working now">
            <strong>Working now</strong>
            {working}
          </nav>
        ) : null}
      </header>

      <section className={styles.region} aria-labelledby="board-needs-you">
        <h2 id="board-needs-you" className="t-object">
          Needs you
        </h2>
        {needsYou.length === 0 ? (
          <p className="t-meta">
            {hiddenNeedsYou === 0 ? "Nothing needs you." : "No mergeable update needs you."}
          </p>
        ) : null}
        {hiddenNeedsYou === 0 ? null : (
          <p className="t-meta">
            {counted(hiddenNeedsYou, "task is", "tasks are")} hidden by Mergeable only.
          </p>
        )}
        <NeedsYouList
          rows={needsYou}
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
            {...(maintain ? { placeholder: "Filter by package, project or status" } : {})}
            onChange={(value) => {
              setFilter(value);
              onFilterChange?.(value);
            }}
          />
          {maintain ? (
            <MaintainControls
              mergeableOnly={mergeableOnly}
              onMergeableOnlyChange={(on) => {
                if (urlMergeable === undefined) setMergeableOnly(on);
                onMergeableOnlyChange?.(on);
              }}
              grouping={grouping}
              onGroupingChange={(value) => {
                if (urlGrouping === undefined) setGrouping(value);
                onGroupingChange?.(value);
              }}
            />
          ) : null}
          {filtering ? (
            <p className={styles.matches} role="status">
              {onlyMergeable
                ? mergeableText(matches, query)
                : matches === 0
                  ? `No card matches "${query}".`
                  : `${counted(matches, "card matches", "cards match")} the filter.`}
            </p>
          ) : null}
          {byDependency || (edges.before === 0 && edges.after === 0) ? null : (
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

        {grouped !== null ? (
          <DependencyGroups
            groups={groupByDependency(grouped)}
            stages={stages}
            empty={
              onlyMergeable && query === ""
                ? "No open update is mergeable right now. Turn off Mergeable only to see all."
                : filtering
                  ? "No open update matches the filter."
                  : "No open update. Add one with New task or bring dependency updates in with /fctry:intake."
            }
            area={board.area}
            showProject={showProject}
            now={now}
            renderers={renderers}
            onAction={onAction}
            copyPrompt={copyPrompt}
            launch={launch}
          />
        ) : (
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
        )}
      </div>

      {cancelled === undefined || onlyMergeable ? null : (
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
