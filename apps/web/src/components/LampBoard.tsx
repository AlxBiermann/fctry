import type { LampState } from "@fctry/core";
import { Lamp } from "./Lamp.tsx";
import { cx } from "./cx.ts";
import styles from "./LampBoard.module.css";

export interface LampCheck {
  id: string;
  state: LampState;
}

export interface LampBoardProps {
  checks: readonly LampCheck[];
  /** The whole gate is green: every `ok` lamp turns `--go`. */
  green: boolean;
  /** `board`: three columns with ids (Gates tab). `strip`: lamps only (cards, Home). */
  variant?: "board" | "strip";
  /** Accessible name of the list. */
  label?: string;
}

/** The signature element: one lamp per gate check, lit by its state. */
export function LampBoard({
  checks,
  green,
  variant = "board",
  label = "Gate checks",
}: LampBoardProps) {
  if (variant === "strip") {
    return (
      <ul role="list" aria-label={label} className={styles.strip}>
        {checks.map((check) => (
          <li key={check.id} data-s={check.state}>
            <Lamp state={check.state} label={check.id} green={green} />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul role="list" aria-label={label} className={styles.board}>
      {checks.map((check) => (
        <li key={check.id} data-s={check.state} className={styles.item}>
          <Lamp state={check.state} label={check.id} green={green} />
          <span className={cx("mono", styles.id)} aria-hidden="true">
            {check.id}
          </span>
        </li>
      ))}
    </ul>
  );
}
