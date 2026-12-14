import type { Proof, ProofCriterion, ProofList } from "@fctry/core";
import { useState } from "react";
import { ActionMenu, Lamp, MachinePanel, cx, textButtonClassName } from "../../components/index.ts";
import { baseName } from "./format.ts";
import { NoteDialog } from "./NoteDialog.tsx";
import { criterionStatuses, type CriterionStatus } from "./proofs.ts";
import styles from "./ProofsTab.module.css";
import type { FileAccess } from "./types.ts";

export const STALE_PROOF = "stale: the change moved since this proof";
export const LAST_CRITERION =
  "The only criterion cannot be removed: a spec needs one. Replace it in the spec instead.";

/** Removes one proof; `reason` is recorded with it. A rejection keeps the dialog open. */
export type RemoveProof = (proof: Proof, reason: string | null) => Promise<void>;
/** Removes a frozen criterion that cannot be proven, with its proofs, for `reason`. */
export type RemoveCriterion = (
  criterion: ProofCriterion,
  reason: string,
  proofIds: string[],
) => Promise<void>;

export interface ProofsTabProps {
  taskId: string;
  proofs: ProofList | undefined;
  files: FileAccess;
  /** Without it (a done or cancelled task) proofs cannot be removed. */
  onRemoveProof?: RemoveProof | undefined;
  /** Without it (a done or cancelled task) criteria cannot be removed. */
  onRemoveCriterion?: RemoveCriterion | undefined;
}

/** The confirmation covers precisely the proofs present when it opened. */
type Removal = { proof: Proof } | { criterion: ProofCriterion; proofIds: string[] };

/** What a proof is called in its remove button and dialog: the criterion and the kind. */
function proofName(proof: Proof): string {
  return proof.criterionId === null
    ? `the ${proof.kind} attachment without a criterion`
    : `the ${proof.kind} proof of ${proof.criterionId}`;
}

function removalDialog(
  removal: Removal,
  changeKey: string | null,
  onRemoveProof: RemoveProof | undefined,
  onRemoveCriterion: RemoveCriterion | undefined,
  onClose: () => void,
) {
  if ("proof" in removal) {
    const { proof } = removal;
    const passes = proof.passed && changeKey !== null && proof.changeKey === changeKey;
    return (
      <NoteDialog
        title="Remove proof"
        sentence={`Removes ${proofName(proof)}${passes ? ", which passes at the current change," : ""} from ${proof.createdAt}. ${proof.kind === "command" ? "Its transcript is deleted." : "Its file is deleted unless another proof uses it."} This cannot be undone.`}
        note={{ label: "Why it is removed (optional)", required: false }}
        onConfirm={(note) => onRemoveProof?.(proof, note)}
        onClose={onClose}
      />
    );
  }
  const { criterion, proofIds } = removal;
  const count = proofIds.length;
  const withProofs =
    count === 0 ? "" : ` and its ${count === 1 ? "proof" : `${String(count)} proofs`}`;
  return (
    <NoteDialog
      title="Remove criterion"
      sentence={`Removes ${criterion.id} (${criterion.claim}) from the frozen proof criteria${withProofs}. The other criteria keep their ids and stay frozen. This cannot be undone; to prove it later, add a criterion in the spec.`}
      note={{ label: "Why it cannot be proven", required: true }}
      onConfirm={(note) => onRemoveCriterion?.(criterion, note ?? "", proofIds)}
      onClose={onClose}
    />
  );
}

function ProofActions({
  proof,
  onRemove,
}: {
  proof: Proof;
  onRemove: ((proof: Proof) => void) | undefined;
}) {
  if (!onRemove) return null;
  return (
    <ActionMenu
      label={`More actions for ${proofName(proof)}: ${proof.caption ?? proof.createdAt} (${proof.id})`}
    >
      <button
        type="button"
        data-danger
        onClick={() => {
          onRemove(proof);
        }}
      >
        Remove proof
      </button>
    </ActionMenu>
  );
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
  onRemove,
}: {
  taskId: string;
  proofs: readonly Proof[];
  files: FileAccess;
  onRemove: ((proof: Proof) => void) | undefined;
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
              <figcaption className={styles.caption}>
                <span>{caption}</span>
                <ProofActions proof={proof} onRemove={onRemove} />
              </figcaption>
            </figure>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * One block per frozen criterion: lamp, id and claim, then its command proof or attachments. A
 * human may remove a proof, or a criterion that cannot be proven, after confirming.
 */
export function ProofsTab({
  taskId,
  proofs,
  files,
  onRemoveProof,
  onRemoveCriterion,
}: ProofsTabProps) {
  const [removal, setRemoval] = useState<Removal | null>(null);
  if (proofs === undefined) return <p className={styles.quiet}>Loading proofs.</p>;
  if (proofs.criteria.length === 0 && proofs.proofs.length === 0) {
    return <p className={styles.quiet}>This task has no proof criteria.</p>;
  }
  const statuses = criterionStatuses(proofs);
  const proven = statuses.every((status) => status.state === "ok");
  // Older attempts and proofs left over after spec edits must remain individually removable.
  const loose = proofs.proofs.filter(
    (proof) =>
      !statuses.some(({ criterion, commandProof }) =>
        proof.kind === "command"
          ? proof === commandProof
          : proof.criterionId === criterion.id && proof.kind === criterion.kind,
      ),
  );
  const last = statuses.length === 1;
  const removeProof =
    onRemoveProof === undefined
      ? undefined
      : (proof: Proof) => {
          setRemoval({ proof });
        };
  return (
    <div className={styles.proofs}>
      {removal === null
        ? null
        : removalDialog(removal, proofs.changeKey, onRemoveProof, onRemoveCriterion, () => {
            setRemoval(null);
          })}
      <p className={styles.quiet}>
        {statuses.length === 0
          ? "This task has no frozen proof criteria."
          : `${String(statuses.filter((status) => status.state === "ok").length)} of ${String(statuses.length)} criteria proven at the current change.`}
      </p>
      <ul role="list" aria-label="Proof criteria" className={styles.list}>
        {statuses.map((status) => {
          const single =
            status.commandProof ?? (status.proofs.length === 1 ? status.proofs[0] : undefined);
          const canRemoveCriterion = !last && onRemoveCriterion !== undefined;
          return (
            <li key={status.criterion.id} className={styles.block}>
              <div className={styles.head}>
                <Lamp state={status.state} label={status.criterion.id} green={proven} />
                <span className="mono">{status.criterion.id}</span>
                <span className={styles.claim}>{status.criterion.claim}</span>
                <span className={styles.kind}>{status.criterion.kind}</span>
                {canRemoveCriterion || (single && removeProof) ? (
                  <ActionMenu label={`More actions for ${status.criterion.id}`}>
                    {single && removeProof ? (
                      <button
                        type="button"
                        onClick={() => {
                          removeProof(single);
                        }}
                      >
                        Remove proof
                      </button>
                    ) : null}
                    {canRemoveCriterion ? (
                      <button
                        type="button"
                        data-danger
                        onClick={() => {
                          const proofIds = proofs.proofs
                            .filter((proof) => proof.criterionId === status.criterion.id)
                            .map((proof) => proof.id);
                          setRemoval({ criterion: status.criterion, proofIds });
                        }}
                      >
                        Remove criterion
                      </button>
                    ) : null}
                  </ActionMenu>
                ) : null}
              </div>
              {onRemoveCriterion !== undefined && last ? (
                <p className={styles.quiet}>{LAST_CRITERION}</p>
              ) : null}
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
                  <VisualProofs
                    taskId={taskId}
                    proofs={status.proofs}
                    files={files}
                    onRemove={single ? undefined : removeProof}
                  />
                </>
              )}
            </li>
          );
        })}
      </ul>
      {loose.length === 0 ? null : (
        <details className={styles.other}>
          <summary className={styles.heading}>Other proofs and attempts ({loose.length})</summary>
          {loose.map((proof) =>
            proof.kind === "command" ? (
              <div className={styles.block} key={proof.id}>
                <div className={styles.caption}>
                  <span>
                    {proof.criterionId} · {proof.command} · {proof.createdAt}
                  </span>
                  <ProofActions proof={proof} onRemove={removeProof} />
                </div>
                <TranscriptPanel taskId={taskId} proof={proof} files={files} />
              </div>
            ) : null,
          )}
          <VisualProofs taskId={taskId} proofs={loose} files={files} onRemove={removeProof} />
        </details>
      )}
    </div>
  );
}
