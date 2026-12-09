import { cx } from "../../components/index.ts";
import { DiffView } from "./DiffView.tsx";
import styles from "./ChangesTab.module.css";
import type { DiffFile, DiffFiles } from "./types.ts";

export interface ChangesTabProps {
  files: DiffFiles | undefined;
  /** The task is done or cancelled: a missing worktree was removed, not yet to be created. */
  finished: boolean;
  file: DiffFile | undefined;
  onSelectFile?: ((path: string) => void) | undefined;
}

function counts(added: number, removed: number): string {
  return `+${String(added)} -${String(removed)}`;
}

/** Changed files with their status letter and line counts, and the selected file's diff. */
export function ChangesTab({ files, finished, file, onSelectFile }: ChangesTabProps) {
  if (files === undefined) return <p className={styles.quiet}>Loading changes.</p>;
  if (!files.worktree) {
    return (
      <p className={styles.quiet}>
        {finished
          ? "The worktree was removed when the task finished."
          : "This task has no worktree yet."}
      </p>
    );
  }
  if (files.files.length === 0) {
    return <p className={styles.quiet}>No file has changed against the merge base yet.</p>;
  }
  const selected = files.files.find((entry) => entry.path === file?.path);
  const added = files.files.reduce((sum, entry) => sum + entry.added, 0);
  const removed = files.files.reduce((sum, entry) => sum + entry.removed, 0);
  return (
    <div className={styles.changes}>
      <p className={styles.quiet}>
        {counts(added, removed)} in {files.files.length}{" "}
        {files.files.length === 1 ? "file" : "files"}
        {files.mergeBase === null ? null : (
          <>
            {" "}
            against <span className="mono">{files.mergeBase.slice(0, 12)}</span>
          </>
        )}
      </p>
      <ul role="list" aria-label="Changed files" className={styles.files}>
        {files.files.map((entry) => {
          const current = entry.path === selected?.path;
          return (
            <li key={entry.path}>
              <button
                type="button"
                className={styles.file}
                aria-current={current ? "true" : undefined}
                onClick={() => onSelectFile?.(entry.path)}
              >
                <span className={cx("mono", styles.status)} title={`status ${entry.status}`}>
                  {entry.status}
                </span>
                <span className={cx("mono", styles.path)}>{entry.path}</span>
                <span className={styles.count}>
                  {entry.binary ? "binary" : counts(entry.added, entry.removed)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {file === undefined || selected === undefined ? (
        <p className={styles.quiet}>Select a file to see its diff.</p>
      ) : selected.binary ? (
        <p className={styles.quiet}>
          <span className="mono">{selected.path}</span> is a binary file; there is no text diff.
        </p>
      ) : (
        <DiffView
          key={file.path}
          path={file.path}
          diff={file.diff}
          badge={counts(selected.added, selected.removed)}
        />
      )}
    </div>
  );
}
