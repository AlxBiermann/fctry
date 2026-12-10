import type { Key, ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./Table.module.css";

export interface TableColumn<Row> {
  key: string;
  header: ReactNode;
  cell: (row: Row) => ReactNode;
  /** `end` for numbers; they also get tabular figures. */
  align?: "start" | "end";
  /** Cells hold machine text (ids, paths, commands) and are set in mono. */
  machine?: boolean;
  /** Fixed column width, e.g. `60px` for a bar cell. */
  width?: string;
}

export interface TableProps<Row> {
  columns: readonly TableColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => Key;
  /** Names the table for assistive technology; visually hidden. */
  caption: string;
  /** Shown in place of the table when there are no rows. */
  empty?: ReactNode;
}

/** A plain data table: 2px `--text` rule under the header, 1px `--line` between rows. */
export function Table<Row>({ columns, rows, rowKey, caption, empty }: TableProps<Row>) {
  if (rows.length === 0 && empty !== undefined) {
    return <p className={styles.empty}>{empty}</p>;
  }
  return (
    <div className={styles.scroll} role="region" aria-label={caption} tabIndex={0}>
      <table className={styles.table}>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                data-align={column.align ?? "start"}
                style={column.width === undefined ? undefined : { width: column.width }}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((column) => (
                <td
                  key={column.key}
                  data-align={column.align ?? "start"}
                  className={cx(column.machine === true && "mono")}
                >
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A 60px plain bar for a rate between 0 and 1. Always `--text`: rates are never green or red. */
export function RateBar({ value, label }: { value: number; label: string }) {
  const clamped = Math.min(1, Math.max(0, value));
  return (
    <span className={styles.bar} role="img" aria-label={label} title={label}>
      <span className={styles.barFill} style={{ width: `${String(clamped * 100)}%` }} />
    </span>
  );
}
