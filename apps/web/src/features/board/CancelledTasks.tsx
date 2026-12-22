import type { TaskSummary } from "@fctry/core";
import { Disclosure } from "../../components/index.ts";
import { ageOf, AppLink, taskHref } from "../cards/index.ts";
import styles from "./CancelledTasks.module.css";

export interface CancelledTasksProps {
  /** Cancelled tasks of the board's process (`task.list` summaries), in any order. */
  tasks: readonly TaskSummary[];
  /** The area whose board lists them; it addresses the detail page. */
  area: string;
  /** At most this many were asked for; a full list says only the newest are shown. */
  limit: number;
  now: number;
}

/**
 * `Cancelled (n)` below a board: a disclosure listing the cancelled tasks newest first, each with
 * its id, title linking to the detail page (where it can be reopened) and when it was cancelled.
 * Nothing shows when no task is cancelled.
 */
export function CancelledTasks({ tasks, area, limit, now }: CancelledTasksProps) {
  if (tasks.length === 0) return null;
  const rows = tasks
    .map((task) => ({ task, at: task.finished_at ?? task.updated_at }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return (
    <Disclosure summary={`Cancelled (${String(tasks.length)})`}>
      {tasks.length >= limit ? (
        <p className="t-meta">The {limit} most recently cancelled tasks.</p>
      ) : null}
      <ul role="list" className={styles.list}>
        {rows.map(({ task, at }) => (
          <li key={task.id} className={styles.row}>
            <span className="mono">{task.id}</span>
            <AppLink href={taskHref(area, task.id)} className={styles.title}>
              {task.title}
            </AppLink>
            <span className={styles.when}>cancelled {ageOf(at, now)} ago</span>
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}
