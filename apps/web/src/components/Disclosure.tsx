import type { ReactNode } from "react";
import styles from "./Disclosure.module.css";

export interface DisclosureProps {
  /** What is inside and how much of it: `Cancelled (3)`. */
  summary: ReactNode;
  children: ReactNode;
}

/** A closed section behind one underlined line, for what only sometimes matters. */
export function Disclosure({ summary, children }: DisclosureProps) {
  return (
    <details className={styles.disclosure}>
      <summary className={styles.summary}>{summary}</summary>
      {children}
    </details>
  );
}
