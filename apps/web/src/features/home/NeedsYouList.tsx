import { ATTENTION_SOURCES, type AttentionRow as Row } from "@fctry/core";
import { useEffect, useRef, useState } from "react";
import {
  AttentionList,
  AttentionRow,
  TextButton,
  cx,
  textButtonClassName,
} from "../../components/index.ts";
import { AppLink, CopyPrompt, ageOf, taskHref, type OnCardAction } from "../cards/index.ts";
import { runHref } from "../cards/link.tsx";
import styles from "./NeedsYouList.module.css";

/** Rows in the order Home lists them: needs human, blocked, awaiting a human, paused. */
export function orderNeedsYou(rows: readonly Row[]): Row[] {
  return [...rows].sort(
    (a, b) => ATTENTION_SOURCES.indexOf(a.source) - ATTENTION_SOURCES.indexOf(b.source),
  );
}

/** The sentence a screen reader hears for rows that newly need the human; empty for none. */
export function arrivalText(rows: readonly Row[]): string {
  const [first] = rows;
  if (first === undefined) return "";
  if (rows.length === 1) return `${first.taskId} ${first.title} needs you: ${first.reason}`;
  return `${String(rows.length)} more tasks need you: ${rows.map((row) => row.taskId).join(", ")}.`;
}

/**
 * Announces rows that join the list after the first render, politely, in a visually hidden
 * status region. Rows present when the page opens are read with the page, not announced.
 */
function useArrivals(rows: readonly Row[]): string {
  const seen = useRef<ReadonlySet<string> | null>(null);
  const [message, setMessage] = useState("");
  useEffect(() => {
    const before = seen.current;
    seen.current = new Set(rows.map((row) => row.taskId));
    if (before === null) return;
    const arrived = rows.filter((row) => !before.has(row.taskId));
    if (arrived.length > 0) setMessage(arrivalText(orderNeedsYou(arrived)));
  }, [rows]);
  return message;
}

export interface NeedsYouListProps {
  rows: readonly Row[];
  /** `All projects` is selected: each row names its project. */
  showProject: boolean;
  now: number;
  onAction?: OnCardAction | undefined;
  /** A runtime is configured: `Resume agent` comes with `Copy prompt`. */
  copyPrompt?: boolean | undefined;
}

/**
 * The `Needs you` rows of Home and of an area board, and a polite live region that announces
 * rows arriving while the page is open. Render it also when there are no rows, so the region
 * exists before the first row arrives; the caller says `Nothing needs you.` beside it.
 */
export function NeedsYouList({ rows, showProject, now, onAction, copyPrompt }: NeedsYouListProps) {
  const arrivals = useArrivals(rows);
  return (
    <>
      <p className="visually-hidden" role="status" aria-live="polite">
        {arrivals}
      </p>
      {rows.length === 0 ? null : (
        <AttentionList label="Needs you">
          {orderNeedsYou(rows).map((row) => {
            // A plugin kind has no area; its detail page lives under the Build route.
            const href =
              row.runId === undefined
                ? taskHref(row.area ?? "build", row.taskId)
                : runHref(row.runId, row.projectId);
            return (
              <AttentionRow
                key={row.taskId}
                id={row.taskId}
                {...(showProject ? { project: row.projectName } : {})}
                title={row.title}
                reason={
                  row.source === "paused"
                    ? `Paused ${ageOf(row.since, now)} ago${row.reason.trim() ? `: ${row.reason}` : ""}`
                    : row.reason
                }
                // A fixed-width action cell keeps every row's columns aligned, whatever its button says.
                action={
                  <span className={cx(styles.action, copyPrompt === true && styles.pair)}>
                    {row.action === "continue" || row.action === "resume" ? (
                      <>
                        {row.action === "resume" && copyPrompt === true ? (
                          <CopyPrompt taskId={row.taskId} launcher="continue" onAction={onAction} />
                        ) : null}
                        <TextButton
                          onClick={() =>
                            onAction?.(row.taskId, {
                              type: "continue",
                              paused: true,
                              stage: row.stage,
                            })
                          }
                        >
                          {row.action === "resume" ? "Resume agent" : "Continue task"}
                          <span className="visually-hidden">{` ${row.taskId} ${row.title}`}</span>
                        </TextButton>
                      </>
                    ) : (
                      <AppLink href={href} className={textButtonClassName}>
                        {row.action === "answer"
                          ? "Answer in Agents"
                          : row.runId === undefined
                            ? "Open"
                            : "Open in Agents"}
                        <span className="visually-hidden">{` ${row.taskId} ${row.title}`}</span>
                      </AppLink>
                    )}
                  </span>
                }
              />
            );
          })}
        </AttentionList>
      )}
    </>
  );
}
