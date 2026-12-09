import type { ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./Kv.module.css";

export interface KvItem {
  key: string;
  value: ReactNode;
  /** The value is machine text (branch, path, id) and is set in mono. */
  machine?: boolean;
}

/** Key and value lines, e.g. the fact rail of a detail page. */
export function Kv({ items }: { items: readonly KvItem[] }) {
  return (
    <dl className={styles.kv}>
      {items.map((item) => (
        <div key={item.key} className={styles.row}>
          <dt className={styles.key}>{item.key}</dt>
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
