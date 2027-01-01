import { DIFF_PREVIEW_LINES } from "@fctry/core";
import { useMemo, useState } from "react";
import { TextButton } from "../../components/index.ts";
import type { CommentOnChange } from "./ChangeComments.tsx";
import styles from "./DiffView.module.css";

export interface DiffViewProps {
  /** The file the diff is of; names the scrolling region. */
  path: string;
  /** The whole unified diff text. */
  diff: string;
  onComment?: CommentOnChange | undefined;
}

export type LineKind = "add" | "del" | "hunk" | "meta" | "ctx";

/** A line of a diff as shown: its kind and, for a changed or context line, its line numbers. */
export interface DiffRow {
  text: string;
  kind: LineKind;
  /** The line number in the old file, on context and removed lines once a hunk header is read. */
  old?: number | undefined;
  /** The line number in the new file, on context and added lines once a hunk header is read. */
  new?: number | undefined;
}

/** Header lines that repeat what the caption names: the paths and the blob ids. */
const REPEATS_CAPTION = /^(?:diff |index |--- |\+\+\+ )/;

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * The lines of a diff to show, numbered from the hunk headers. A file section's header runs from
 * its `diff ` line (or the start) to its first `@@`; only there are `---` and `+++` file names,
 * and those, the `diff ` and the `index ` line are left out. After it, a line starting with `---`
 * or `+++` is a removed or added line whose content starts with `--` or `++`.
 */
export function diffRows(lines: readonly string[]): DiffRow[] {
  const rows: DiffRow[] = [];
  let header = true;
  // Unknown until a hunk header that parses: lines are then shown without numbers.
  let old: number | undefined;
  let next: number | undefined;
  for (const text of lines) {
    if (text.startsWith("diff ")) {
      header = true;
      old = undefined;
      next = undefined;
      continue;
    }
    if (text.startsWith("@@")) {
      header = false;
      const match = HUNK.exec(text);
      old = match === null ? undefined : Number(match[1]);
      next = match === null ? undefined : Number(match[2]);
      rows.push({ text, kind: "hunk" });
    } else if (header) {
      if (!REPEATS_CAPTION.test(text)) rows.push({ text, kind: "meta" });
    } else if (text.startsWith("\\")) {
      rows.push({ text, kind: "meta" });
    } else if (text.startsWith("+")) {
      rows.push({ text, kind: "add", new: next });
      if (next !== undefined) next += 1;
    } else if (text.startsWith("-")) {
      rows.push({ text, kind: "del", old });
      if (old !== undefined) old += 1;
    } else {
      rows.push({ text, kind: "ctx", old, new: next });
      if (old !== undefined) old += 1;
      if (next !== undefined) next += 1;
    }
  }
  return rows;
}

/** Splits a diff into lines; a trailing newline does not count as an extra line. */
export function diffLines(diff: string): string[] {
  if (diff === "") return [];
  const lines = diff.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * The lines of a unified diff, for a machine panel: code in the machine text colour, an added
 * line on `--diff-add` with its `+` in `--go`, a removed one on `--diff-del` with its `-` in
 * `--hold`, each with its old and new line number in a gutter drawn from `data-o` and `data-n`. Over 2000
 * shown lines it shows the first 2000 and `Show whole diff`.
 */
export function DiffView({ path, diff, onComment }: DiffViewProps) {
  const [whole, setWhole] = useState(false);
  const rows = useMemo(() => diffRows(diffLines(diff)), [diff]);
  const cut = !whole && rows.length > DIFF_PREVIEW_LINES;
  const shown = cut ? rows.slice(0, DIFF_PREVIEW_LINES) : rows;
  return (
    <>
      <pre className={styles.body} tabIndex={0} role="region" aria-label={`Diff of ${path}`}>
        <code className={styles.lines}>
          {shown.map((row, index) => (
            <span
              key={index}
              className={styles.line}
              data-k={row.kind}
              data-o={row.old}
              data-n={row.new}
            >
              {row.kind === "add" || row.kind === "del" ? (
                <>
                  {onComment && (row.new ?? row.old) !== undefined ? (
                    // The file caption offers the same action by keyboard, with a line input.
                    // A long diff must not insert thousands of stops in the tab order.
                    <button
                      type="button"
                      tabIndex={-1}
                      className={styles.comment}
                      aria-label={`Comment on ${row.kind === "add" ? "added" : "removed"} line ${String(row.new ?? row.old)} in ${path}`}
                      title="Comment on this line"
                      onClick={() => {
                        onComment({
                          path,
                          side: row.kind === "del" ? "before" : "after",
                          line: String(row.new ?? row.old),
                        });
                      }}
                    />
                  ) : null}
                  <span className="visually-hidden">
                    {row.kind === "add" ? "added: " : "removed: "}
                  </span>
                  <span className={styles.sign}>{row.text.slice(0, 1)}</span>
                  {row.text.slice(1)}
                </>
              ) : (
                row.text
              )}
            </span>
          ))}
        </code>
      </pre>
      {cut ? (
        <p className={styles.cut}>
          <span>
            Showing the first {DIFF_PREVIEW_LINES} of {rows.length} lines.
          </span>
          <TextButton
            onClick={() => {
              setWhole(true);
            }}
          >
            Show whole diff
          </TextButton>
        </p>
      ) : null}
    </>
  );
}
