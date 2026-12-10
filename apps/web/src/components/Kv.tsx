import type { ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./Kv.module.css";

export interface KvItem {
  key: string;
  value: ReactNode;
  /** The value is machine text (branch, path, id) and is set in mono. */
  machine?: boolean;
}

/**
 * A label in sentence case: the first letter of an all-lowercase first word is raised
 * (`project` → `Project`); a word that already holds a capital (`PR`, `CI steps`) stays as it is.
 */
export function sentenceCase(label: string): string {
  const first = label.split(" ", 1)[0] ?? "";
  if (first !== first.toLowerCase()) return label;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Key and value lines, e.g. the fact rail of a detail page. Keys show in sentence case. */
export function Kv({ items }: { items: readonly KvItem[] }) {
  return (
    <dl className={styles.kv}>
      {items.map((item) => (
        <div key={item.key} className={styles.row}>
          <dt className={styles.key}>{sentenceCase(item.key)}</dt>
          <dd
            className={cx(
              styles.value,
              item.machine === true && "mono",
              item.machine === true && styles.machine,
            )}
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
