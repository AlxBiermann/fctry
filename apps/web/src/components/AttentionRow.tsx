import type { ReactNode } from "react";
import styles from "./AttentionRow.module.css";

export interface AttentionRowProps {
  /** Task id, set in mono. */
  id: string;
  /** Project name; shown when the view spans several projects. */
  project?: string;
  /** Task title; may be a link to the task. */
  title: ReactNode;
  /** One sentence saying why the human is needed. */
  reason: string;
  /** One text button, e.g. `Open` or `Continue task`. */
  action: ReactNode;
}

/** A list of rows that need the human. Attention is the 4px `--hold` bar, never a red card. */
export function AttentionList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul role="list" aria-label={label} className={styles.list}>
      {children}
    </ul>
  );
}

/** One row of an {@link AttentionList}. */
export function AttentionRow({ id, project, title, reason, action }: AttentionRowProps) {
  return (
    <li className={styles.row}>
      <span className={styles.ident}>
        <span className="mono">{id}</span>
        {project === undefined ? null : <span className={styles.project}>{project}</span>}
      </span>
      <span className={styles.title}>{title}</span>
      <span className={styles.reason}>{reason}</span>
      <span className={styles.action}>{action}</span>
    </li>
  );
}
