import { useState, type ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./VerdictBar.module.css";

/**
 * `hold`: needs a human or a red gate. `go`: green, merged, done. `surface-2`: paused.
 * `neutral`: every other state, on `--surface-2` like paused, so red stays the loudest signal.
 */
export type VerdictFill = "hold" | "go" | "surface-2" | "neutral";

export interface VerdictBarProps {
  fill: VerdictFill;
  /** The verdict sentence. */
  children: ReactNode;
  /** Set the verdict in mono when it is a machine line such as `gate: RED (lint)`. */
  machine?: boolean;
  /** Right side of the bar, e.g. `fix round 1 of 2`. */
  aside?: ReactNode;
  /**
   * Identity of the verdict; the fill sweeps in when it or `fill` changes. Defaults to the text
   * when `children` is a string or number.
   */
  verdict?: string;
}

/** The loudest element of a detail page. Its fill sweeps in from the left when the verdict changes. */
export function VerdictBar({ fill, children, machine = false, aside, verdict }: VerdictBarProps) {
  const text = typeof children === "string" || typeof children === "number" ? String(children) : "";
  const identity = `${fill}\n${verdict ?? text}`;
  const [shown, setShown] = useState(identity);
  const [changes, setChanges] = useState(0);
  if (shown !== identity) {
    setShown(identity);
    setChanges(changes + 1);
  }
  return (
    <div className={styles.verdict} data-fill={fill} role="status">
      <span
        key={changes}
        className={styles.fill}
        data-sweep={changes > 0 ? "" : undefined}
        aria-hidden="true"
      />
      <span className={cx(machine && "mono", styles.word, machine && styles.machine)}>
        {children}
      </span>
      {aside === undefined ? null : <span className={styles.aside}>{aside}</span>}
    </div>
  );
}
