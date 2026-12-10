import { ATTENTION_SOURCES, type AttentionRow as Row } from "@fctry/core";
import {
  AttentionList,
  AttentionRow,
  TextButton,
  cx,
  textButtonClassName,
} from "../../components/index.ts";
import { AppLink, CopyPrompt, ageOf, taskHref, type OnCardAction } from "../cards/index.ts";
import styles from "./NeedsYouList.module.css";

/** Rows in the order Home lists them: needs human, blocked, awaiting a human, paused. */
export function orderNeedsYou(rows: readonly Row[]): Row[] {
  return [...rows].sort(
    (a, b) => ATTENTION_SOURCES.indexOf(a.source) - ATTENTION_SOURCES.indexOf(b.source),
  );
}

export interface NeedsYouListProps {
  rows: readonly Row[];
  /** `All projects` is selected: each row names its project. */
  showProject: boolean;
  now: number;
  onAction?: OnCardAction | undefined;
  /** herdr is on: `Continue task` comes with `Copy prompt`. */
  copyPrompt?: boolean | undefined;
}

/** The `Needs you` rows of Home and of an area board. */
export function NeedsYouList({ rows, showProject, now, onAction, copyPrompt }: NeedsYouListProps) {
  return (
    <AttentionList label="Needs you">
      {orderNeedsYou(rows).map((row) => {
        // A plugin kind has no area; its detail page lives under the Build route.
        const href = taskHref(row.area ?? "build", row.taskId);
        return (
          <AttentionRow
            key={row.taskId}
            id={row.taskId}
            {...(showProject ? { project: row.projectName } : {})}
            title={row.title}
            reason={
              row.source === "paused"
                ? `Paused ${ageOf(row.since, now)} ago: ${row.reason}`
                : row.reason
            }
            // A fixed-width action cell keeps every row's columns aligned, whatever its button says.
            action={
              <span className={cx(styles.action, copyPrompt === true && styles.pair)}>
                {row.action === "continue" ? (
                  <>
                    {copyPrompt === true ? (
                      <CopyPrompt taskId={row.taskId} launcher="continue" onAction={onAction} />
                    ) : null}
                    <TextButton onClick={() => onAction?.(row.taskId, { type: "continue" })}>
                      Continue task
                    </TextButton>
                  </>
                ) : (
                  <AppLink href={href} className={textButtonClassName}>
                    Open
                  </AppLink>
                )}
              </span>
            }
          />
        );
      })}
    </AttentionList>
  );
}
