import {
  PLUGIN_APPROVAL_FILE_CAP_BYTES,
  PLUGIN_FILE_TEXT_CAP_BYTES,
  type PluginFile,
  type PluginFileText,
} from "@fctry/core";
import { useId, useState } from "react";
import { MachinePanel, TextButton } from "../../components/index.ts";
import { ActionError, errorMessage } from "../settings/AdminLayout.tsx";
import { formatBytes } from "../stats/format.ts";
import styles from "./PluginDetailPage.module.css";

/** Reads one file of the plugin for the viewer: `plugin.file`. */
export type ReadPluginFile = (path: string) => Promise<PluginFileText>;

type Shown =
  | { state: "reading" }
  | { state: "read"; file: PluginFileText }
  | { state: "failed"; message: string };

/**
 * Every file of the plugin with size and sha256, each opening to a read-only view of its text.
 * A file above the approval cap is listed but not covered by the approval.
 */
export function PluginFiles({
  files,
  readFile,
}: {
  files: readonly PluginFile[];
  readFile: ReadPluginFile;
}) {
  if (files.length === 0) return <p className={styles.empty}>No file.</p>;
  return (
    <ul role="list" className={styles.files}>
      {files.map((file) => (
        <FileRow key={file.path} file={file} readFile={readFile} />
      ))}
    </ul>
  );
}

function FileRow({ file, readFile }: { file: PluginFile; readFile: ReadPluginFile }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const viewerId = useId();
  const open = shown !== null;

  function toggle() {
    if (open) {
      setShown(null);
      return;
    }
    setShown({ state: "reading" });
    readFile(file.path).then(
      (read) => {
        setShown((current) => (current === null ? null : { state: "read", file: read }));
      },
      (reason: unknown) => {
        setShown((current) =>
          current === null ? null : { state: "failed", message: errorMessage(reason) },
        );
      },
    );
  }

  return (
    <li className={styles.file}>
      <div className={styles.fileHead}>
        <span className={styles.filePath}>{file.path}</span>
        <span className={styles.fileSize}>{formatBytes(file.size)}</span>
        <TextButton
          aria-expanded={open}
          aria-controls={viewerId}
          aria-label={`${open ? "Hide" : "Show"} ${file.path}`}
          onClick={toggle}
        >
          {open ? "Hide file" : "Show file"}
        </TextButton>
      </div>
      <p className={styles.fileMeta}>
        <span className={styles.hash}>{file.sha256}</span>
        {file.covered ? null : (
          <span>
            Not covered by the approval: larger than {formatBytes(PLUGIN_APPROVAL_FILE_CAP_BYTES)}.
          </span>
        )}
      </p>
      <div id={viewerId} hidden={!open}>
        {shown === null ? null : shown.state === "reading" ? (
          <p className="t-meta">Reading the file.</p>
        ) : shown.state === "failed" ? (
          <ActionError message={shown.message} />
        ) : shown.file.binary ? (
          <p className="t-meta">This is a binary file. It is not shown as text.</p>
        ) : (
          <div className={styles.viewer}>
            <MachinePanel
              caption={file.path}
              {...(shown.file.truncated
                ? { badge: `cut at ${formatBytes(PLUGIN_FILE_TEXT_CAP_BYTES)}` }
                : {})}
              pre
            >
              {shown.file.text}
            </MachinePanel>
          </div>
        )}
      </div>
    </li>
  );
}
