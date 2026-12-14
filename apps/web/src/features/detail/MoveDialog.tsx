import { TASK_STATUSES, taskStatusSchema, type TaskDetail, type TaskStatus } from "@fctry/core";
import { useEffect, useId, useRef, useState, type SubmitEvent } from "react";
import {
  Button,
  cx,
  Field,
  Select,
  sentenceCase,
  TextButton,
  Textarea,
} from "../../components/index.ts";
import { errorText } from "../../lib/rpc.ts";
import { ActionError } from "../settings/AdminLayout.tsx";
import { statusWord } from "./format.ts";
import {
  confirmBlock,
  confirmLabel,
  consequences,
  continueBlock,
  isHeld,
  retarget,
  sameSnapshot,
  snapshotOf,
  stageTitle,
  statusAllowed,
  type MoveMode,
  type MoveRequest,
  type MoveTarget,
} from "./move.ts";
import styles from "./MoveDialog.module.css";
import noteStyles from "./NoteDialog.module.css";

export interface MoveDialogProps {
  task: TaskDetail;
  /** Opened to resume a held stage: the task's own stage with `Move and continue` chosen. */
  resume: boolean;
  onConfirm: (request: MoveRequest) => Promise<void> | void;
  onClose: () => void;
}

/**
 * The human-only move of a task to any stage and status. It names the target and what follows
 * from it, keeps the state it was opened against, and refuses to confirm once the task moved on.
 * `Esc` and `Close` dismiss it unless the move is running.
 */
export function MoveDialog({ task, resume, onConfirm, onClose }: MoveDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const sentenceId = useId();
  const modeName = useId();
  const moveId = useId();
  const continueId = useId();
  const moveHintId = useId();
  const continueHintId = useId();
  const blockId = useId();
  const [opened, setOpened] = useState(() => snapshotOf(task));
  const [target, setTarget] = useState<MoveTarget>({ stage: task.stage, status: task.status });
  const [mode, setMode] = useState<MoveMode>(resume ? "continue" : "move");
  const [correction, setCorrection] = useState("");
  const [note, setNote] = useState("");
  const [handover, setHandover] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null || dialog.open) return;
    dialog.showModal();
  }, []);

  const { process } = task;
  const current = snapshotOf(task);
  // A confirmed move refreshes the task before the dialog closes; that is no staleness.
  const stale = !pending && !sameSnapshot(opened, current);
  const continueReason = continueBlock(task, target);
  const block = confirmBlock(task, target, mode);
  const title = resume ? "Resume automation" : "Move task";
  const stageName = stageTitle(process, target.stage);
  const asks = target.status === "needs_human";

  function change(next: { stage: string } | { status: TaskStatus }) {
    const fixed = retarget(process, target, next);
    const notes = fixed.correction === null ? [] : [fixed.correction];
    let nextMode = mode;
    const reason = continueBlock(task, fixed.target);
    if (mode === "continue" && reason !== null) {
      nextMode = "move";
      notes.push(`Switched to Move only: ${reason}`);
    }
    setTarget(fixed.target);
    setMode(nextMode);
    setCorrection(notes.join(" "));
    setError(null);
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (pending || stale || block !== null) return;
    const reason = note.trim();
    const summary = handover.trim();
    setPending(true);
    setError(null);
    try {
      const result = onConfirm({
        ...target,
        mode,
        note: reason === "" ? null : reason,
        handover: target.status === "paused" && summary !== "" ? summary : null,
        expected: opened,
      });
      if (result !== undefined) await result;
    } catch (failure) {
      setError(errorText(failure));
      setPending(false);
      return;
    }
    onClose();
  }

  return (
    <dialog
      ref={ref}
      className={cx(noteStyles.dialog, styles.dialog)}
      aria-labelledby={titleId}
      aria-describedby={sentenceId}
      onCancel={(event) => {
        if (pending) event.preventDefault();
      }}
      onClose={onClose}
    >
      <form className={noteStyles.form} onSubmit={(event) => void submit(event)} noValidate>
        <h2 id={titleId} className={noteStyles.title}>
          {title}
        </h2>
        <p id={sentenceId} className={noteStyles.sentence}>
          {task.id} is in {stageTitle(process, opened.stage)} ({statusWord(opened.status)}
          {opened.automationHeld && opened.status === "active" ? ", held" : ""}). A move skips
          transitions and guards.
        </p>
        {stale ? (
          <div className={styles.stale} role="alert">
            <p>
              {task.id} changed while this dialog was open: it is now in{" "}
              {stageTitle(process, current.stage)} ({statusWord(current.status)}
              {isHeld(task) ? ", held" : ""}). Check the move against the new state.
            </p>
            <TextButton
              onClick={() => {
                setOpened(current);
                setError(null);
              }}
            >
              Use the new state
            </TextButton>
          </div>
        ) : null}
        <div>
          <div className={styles.target}>
            <Field label="Stage">
              {(control) => (
                <Select
                  {...control}
                  disabled={pending}
                  autoFocus={!resume}
                  value={target.stage}
                  onChange={(event) => {
                    change({ stage: event.target.value });
                  }}
                >
                  {process.stages.map((stage) => (
                    <option key={stage.id} value={stage.id}>
                      {stage.title}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Status">
              {(control) => (
                <Select
                  {...control}
                  disabled={pending}
                  value={target.status}
                  onChange={(event) => {
                    change({ status: taskStatusSchema.parse(event.target.value) });
                  }}
                >
                  {TASK_STATUSES.map((status) => (
                    <option key={status} value={status} disabled={!statusAllowed(process, status)}>
                      {sentenceCase(statusWord(status))}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <p role="status" className={styles.correction}>
            {correction}
          </p>
        </div>
        <fieldset className={styles.modes} disabled={pending}>
          <legend className={styles.legend}>After the move</legend>
          <div className={styles.mode}>
            <input
              id={moveId}
              type="radio"
              name={modeName}
              checked={mode === "move"}
              aria-describedby={moveHintId}
              onChange={() => {
                setMode("move");
                setCorrection("");
              }}
            />
            <label htmlFor={moveId}>Move only</label>
            <span id={moveHintId} className={styles.modeHint}>
              Nothing starts on its own.
            </span>
          </div>
          <div className={styles.mode}>
            <input
              id={continueId}
              type="radio"
              name={modeName}
              checked={mode === "continue"}
              disabled={continueReason !== null}
              aria-describedby={continueHintId}
              onChange={() => {
                setMode("continue");
                setCorrection("");
              }}
            />
            <label htmlFor={continueId}>Move and continue</label>
            <span id={continueHintId} className={styles.modeHint}>
              {continueReason === null
                ? `fctry carries on in ${stageName} as if the task had arrived there.`
                : `Not available: ${continueReason}`}
            </span>
          </div>
        </fieldset>
        <ul className={styles.effects} aria-label="What happens">
          {consequences(task, target, mode).map((effect) => (
            <li key={effect}>{effect}</li>
          ))}
        </ul>
        <Field
          label={asks ? "What needs deciding (optional)" : "Reason (optional)"}
          hint={
            asks
              ? "Shown under Needs you and kept in the activity."
              : "Kept in the task's activity."
          }
        >
          {(control) => (
            <Textarea
              {...control}
              className={styles.note}
              rows={2}
              readOnly={pending}
              value={note}
              onChange={(event) => {
                setNote(event.target.value);
                setError(null);
              }}
            />
          )}
        </Field>
        {target.status === "paused" ? (
          <Field
            label="Handover for the next agent (optional)"
            hint={`Without one, the handover only says the task was paused in ${stageName}.`}
          >
            {(control) => (
              <Textarea
                {...control}
                className={styles.note}
                rows={2}
                readOnly={pending}
                value={handover}
                onChange={(event) => {
                  setHandover(event.target.value);
                  setError(null);
                }}
              />
            )}
          </Field>
        ) : null}
        <ActionError message={error} />
        {block === null || stale ? null : (
          <p id={blockId} className={styles.block}>
            {block}
          </p>
        )}
        <div className={noteStyles.buttons}>
          <Button
            type="submit"
            disabled={pending || stale || block !== null}
            autoFocus={resume}
            {...(block === null || stale ? {} : { "aria-describedby": blockId })}
          >
            {confirmLabel(task, target, mode)}
          </Button>
          <TextButton
            disabled={pending}
            onClick={() => {
              ref.current?.close();
            }}
          >
            Close
          </TextButton>
        </div>
      </form>
    </dialog>
  );
}
