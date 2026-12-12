import type { Proof, ProofList } from "@fctry/core";
import { useState } from "react";
import { Lamp, MachinePanel, cx, textButtonClassName } from "../../components/index.ts";
import { baseName } from "./format.ts";
import { criterionStatuses, type CriterionStatus } from "./proofs.ts";
import styles from "./ProofsTab.module.css";
import type { FileAccess } from "./types.ts";

export const STALE_PROOF = "stale: the change moved since this proof";

export interface ProofsTabProps {
  taskId: string;
  proofs: ProofList | undefined;
  files: FileAccess;
}

type Transcript =
  { state: "idle" | "loading" } | { state: "done"; text: string } | { state: "error" };

function TranscriptPanel({
  taskId,
  proof,
  files,
}: {
  taskId: string;
  proof: Proof;
  files: FileAccess;
}) {
  const [transcript, setTranscript] = useState<Transcript>({ state: "idle" });
  const path = proof.transcriptPath;
  if (path === null) return null;
  return (
    <details
      className={styles.transcript}
      onToggle={(event) => {
        if (
          !event.currentTarget.open ||
          transcript.state === "loading" ||
          transcript.state === "done"
        )
          return;
        setTranscript({ state: "loading" });
        files.loadTranscript(taskId, path).then(
          (text) => {
            setTranscript({ state: "done", text });
          },
          () => {
            setTranscript({ state: "error" });
          },
        );
      }}
    >
      <summary className={cx(textButtonClassName, styles.summary)}>Transcript</summary>
      {transcript.state === "done" ? (
        <MachinePanel caption={baseName(path)} pre>
          {transcript.text}
        </MachinePanel>
      ) : (
        <p className={styles.quiet}>
          {transcript.state === "error"
            ? "The transcript could not be loaded. Check that the daemon is running, then open it again."
            : "Loading the transcript."}
        </p>
      )}
    </details>
  );
}

function CommandProof({
  taskId,
  status,
  files,
}: {
  taskId: string;
  status: CriterionStatus;
  files: FileAccess;
}) {
  const proof = status.commandProof;
  if (status.criterion.kind !== "command") return null;
  const expect = status.criterion;
  return (
    <div className={styles.command}>
      <MachinePanel
        caption={expect.command}
        badge={proof?.exitCode == null ? "not run" : `exit ${String(proof.exitCode)}`}
        {...(proof === undefined || status.stale
          ? {}
          : { tone: proof.passed ? ("go" as const) : ("hold" as const) })}
        pre
      >
        {`expects exit ${String(expect.expectExit)}${expect.expectOutput === null ? "" : `\noutput matches /${expect.expectOutput}/m`}`}
      </MachinePanel>
      {proof === undefined ? null : (
        <TranscriptPanel key={proof.id} taskId={taskId} proof={proof} files={files} />
      )}
    </div>
  );
}

function VisualProofs({
  taskId,
  proofs,
  files,
}: {
  taskId: string;
  proofs: readonly Proof[];
  files: FileAccess;
}) {
  const media = proofs.filter((proof) => proof.artifactPath !== null);
  if (media.length === 0) return null;
  return (
    <ul role="list" className={styles.media} aria-label="Attachments">
      {media.map((proof) => {
        const url = files.artifactUrl(taskId, proof.artifactPath ?? "");
        const caption = proof.caption ?? proof.claim ?? baseName(proof.artifactPath ?? "");
        return (
          <li key={proof.id}>
            <figure className={styles.figure}>
              {proof.kind === "video" ? (
                // The fragment makes the browser load and show the first frame behind the controls.
                <video controls preload="metadata" src={`${url}#t=0.1`} className={styles.video}>
                  <a href={url}>Download the video</a>
                </video>
              ) : (
                <a href={url} target="_blank" rel="noreferrer" className={styles.shot}>
                  <img src={url} alt={caption} loading="lazy" />
                  <span className="visually-hidden">, opens full size</span>
                </a>
              )}
              <figcaption className={styles.caption}>{caption}</figcaption>
            </figure>
          </li>
        );
      })}
    </ul>
  );
}

/** One block per frozen criterion: lamp, id and claim, then its command proof or attachments. */
export function ProofsTab({ taskId, proofs, files }: ProofsTabProps) {
  if (proofs === undefined) return <p className={styles.quiet}>Loading proofs.</p>;
  if (proofs.criteria.length === 0) {
    return <p className={styles.quiet}>This task has no proof criteria.</p>;
  }
  const statuses = criterionStatuses(proofs);
  const proven = statuses.every((status) => status.state === "ok");
  const loose = proofs.proofs.filter((proof) => proof.criterionId === null);
  return (
    <div className={styles.proofs}>
      <p className={styles.quiet}>
        {statuses.filter((status) => status.state === "ok").length} of {statuses.length} criteria
        proven at the current change.
      </p>
      <ul role="list" aria-label="Proof criteria" className={styles.list}>
        {statuses.map((status) => (
          <li key={status.criterion.id} className={styles.block}>
            <p className={styles.head}>
              <Lamp state={status.state} label={status.criterion.id} green={proven} />
              <span className="mono">{status.criterion.id}</span>
              <span className={styles.claim}>{status.criterion.claim}</span>
              <span className={styles.kind}>{status.criterion.kind}</span>
            </p>
            {status.proofs.length === 0 ? (
              <p className={styles.quiet}>
                {status.criterion.kind === "command"
                  ? "No proof yet. The gate runs this command when the task moves to Validating."
                  : `No proof yet. Attach a ${status.criterion.kind} with "fctry proof attach"; the gate checks for it when the task moves to Validating.`}
              </p>
            ) : (
              <>
                {status.stale ? <p className={styles.quiet}>{STALE_PROOF}</p> : null}
                <CommandProof taskId={taskId} status={status} files={files} />
                <VisualProofs taskId={taskId} proofs={status.proofs} files={files} />
              </>
            )}
          </li>
        ))}
      </ul>
      {loose.length === 0 ? null : (
        <section aria-labelledby="loose-proofs" className={styles.block}>
          <h2 id="loose-proofs" className={styles.heading}>
            Attachments without a criterion
          </h2>
          <VisualProofs taskId={taskId} proofs={loose} files={files} />
        </section>
      )}
    </div>
  );
}
