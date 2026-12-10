import type { ReactNode } from "react";
import styles from "./Shell.module.css";

export interface ShellProps {
  /** The navigation column, normally a `Sidebar`. */
  sidebar: ReactNode;
  children: ReactNode;
}

/** Page frame: fixed navigation (13rem, or a 3.5rem icon rail) and a scrolling content column with fluid padding. */
export function Shell({ sidebar, children }: ShellProps) {
  return (
    <div className={styles.shell}>
      <a href="#main" className={styles.skip}>
        Skip to content
      </a>
      {sidebar}
      <main id="main" className={styles.content} tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
