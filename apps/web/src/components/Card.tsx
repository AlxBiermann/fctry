import type { ReactNode } from "react";
import styles from "./Card.module.css";

export interface CardProps {
  /** Task id, set in mono. */
  id: string;
  /** Project name, right-aligned; pass it only when `All projects` is selected. */
  project?: string;
  /** Task title, clamped to two lines. A link inside it makes the whole card clickable. */
  title: ReactNode;
  /** The lines of the column's card template. */
  children?: ReactNode;
  /** `--surface-2` footer, e.g. `Paused 2 h ago` or `Agent is waiting for input`. */
  footer?: ReactNode;
  /** The task needs the human: a 4px `--hold` left bar. */
  attention?: boolean;
}

/** The base every card template builds on: id line, title, template body, optional footer. */
export function Card({ id, project, title, children, footer, attention = false }: CardProps) {
  return (
    <article className={styles.card} data-attention={attention ? "" : undefined}>
      <div className={styles.main}>
        <p className={styles.idLine}>
          <span className="mono">{id}</span>
          {project === undefined ? null : <span className={styles.project}>{project}</span>}
        </p>
        <h3 className={styles.title}>{title}</h3>
        {children === undefined ? null : <div className={styles.body}>{children}</div>}
      </div>
      {footer === undefined ? null : <div className={styles.footer}>{footer}</div>}
    </article>
  );
}
