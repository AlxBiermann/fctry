import type { AgentActivity } from "./runs.ts";
import styles from "./AgentMark.module.css";

/** The same square on a card, in the run list and in the console. Always pair it with words. */
export function AgentMark({ activity }: { activity: AgentActivity }) {
  return <span className={styles.mark} data-activity={activity} aria-hidden="true" />;
}
