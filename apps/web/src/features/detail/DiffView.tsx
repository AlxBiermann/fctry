import { DIFF_PREVIEW_LINES } from "@fctry/core";
import { useState } from "react";
import { MachinePanel, TextButton } from "../../components/index.ts";
import styles from "./DiffView.module.css";

export interface DiffViewProps {
  path: string;
  /** The whole unified diff text. */
  diff: string;
  /** `+n -n` for the caption badge. */
  badge?: string;
}

export type LineKind = "add" | "del" | "hunk" | "meta" | "ctx";

/**
 * The kind of each diff line. A file section's header runs from its `diff ` line (or the start)
 * to its first `@@`; only there are `---` and `+++` file names. After it, a line starting with
 * `---` or `+++` is a removed or added line whose content starts with `--` or `++`.
 */
export function lineKinds(lines: readonly string[]): LineKind[] {
  let header = true;
  return lines.map((line) => {
    if (line.startsWith("diff ")) {
      header = true;
      return "meta";
    }
    if (line.startsWith("@@")) {
      header = false;
      return "hunk";
    }
    if (header || line.startsWith("\\")) return "meta";
    if (line.startsWith("+")) return "add";
    if (line.startsWith("-")) return "del";
    return "ctx";
  });
}

/** Splits a diff into lines; a trailing newline does not count as an extra line. */
export function diffLines(diff: string): string[] {
  if (diff === "") return [];
  const lines = diff.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * A file's unified diff on a machine panel: added lines in `--go`, removed in `--hold`. Over
 * 2000 lines it shows the first 2000 and `Show whole diff`.
 */
export function DiffView({ path, diff, badge }: DiffViewProps) {
  const [whole, setWhole] = useState(false);
  const lines = diffLines(diff);
  const kinds = lineKinds(lines);
  const cut = !whole && lines.length > DIFF_PREVIEW_LINES;
  const shown = cut ? lines.slice(0, DIFF_PREVIEW_LINES) : lines;
  return (
    <div className={styles.view}>
      <MachinePanel caption={path} {...(badge === undefined ? {} : { badge })} pre>
        {shown.map((line, index) => {
          const kind = kinds[index] ?? "ctx";
          return (
            <span key={index} className={styles.line} data-k={kind}>
              {kind === "add" ? <span className="visually-hidden">added: </span> : null}
              {kind === "del" ? <span className="visually-hidden">removed: </span> : null}
              {line === "" ? " " : line}
            </span>
          );
        })}
      </MachinePanel>
      {cut ? (
        <p className={styles.cut}>
          <span>
            Showing the first {DIFF_PREVIEW_LINES} of {lines.length} lines.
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
    </div>
  );
}
