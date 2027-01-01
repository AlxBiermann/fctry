import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button, Field, TextButton, Textarea } from "../../components/index.ts";
import { errorText } from "../../lib/rpc.ts";
import { ActionError } from "../settings/AdminLayout.tsx";
import styles from "./NoteDialog.module.css";

export interface NoteDialogProps {
  /** The action's name, used as the dialog title and its confirm button. */
  title: string;
  sentence: ReactNode;
  /** Null keeps an unsent draft open to copy after its action became unavailable. */
  confirmLabel?: string | null;
  alternative?: { label: string; onConfirm: NoteDialogProps["onConfirm"] } | undefined;
  /** The note field; without it the dialog only confirms the action. */
  note?: { label: string; required: boolean; initial?: string | undefined } | undefined;
  onConfirm: (note: string | null) => Promise<void> | void;
  onClose: () => void;
}

/**
 * A modal that confirms an action, asking for a note first when the action takes one. `Esc` and
 * `Close` dismiss it unless the action is still running.
 */
export function NoteDialog({
  title,
  sentence,
  confirmLabel = title,
  alternative,
  note: field,
  onConfirm,
  onClose,
}: NoteDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const sentenceId = useId();
  const [note, setNote] = useState(field?.initial ?? "");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null || dialog.open) return;
    dialog.showModal();
  }, []);

  async function submit(confirm: NoteDialogProps["onConfirm"]) {
    if (pending || confirmLabel === null) return;
    const text = note.trim();
    if (field?.required === true && text === "") {
      setFieldError(`${field.label} is required.`);
      return;
    }
    setPending(true);
    setError(null);
    try {
      const result = confirm(text === "" ? null : text);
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
      className={styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={sentenceId}
      onCancel={(event) => {
        if (pending) event.preventDefault();
      }}
      onClose={onClose}
    >
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          void submit(onConfirm);
        }}
        noValidate
      >
        <h2 id={titleId} className={styles.title}>
          {title}
        </h2>
        <p id={sentenceId} className={styles.sentence}>
          {sentence}
        </p>
        {field === undefined ? null : (
          <Field label={field.label} {...(fieldError === null ? {} : { error: fieldError })}>
            {(control) => (
              <Textarea
                {...control}
                rows={field.initial ? 9 : 4}
                required={field.required}
                autoFocus
                readOnly={pending}
                value={note}
                onChange={(event) => {
                  setNote(event.target.value);
                  setFieldError(null);
                  setError(null);
                }}
              />
            )}
          </Field>
        )}
        <ActionError message={error} />
        <div className={styles.buttons}>
          {confirmLabel === null ? null : (
            <Button
              key={confirmLabel}
              type="submit"
              disabled={pending}
              autoFocus={field === undefined}
            >
              {confirmLabel}
            </Button>
          )}
          {alternative === undefined || confirmLabel === null ? null : (
            <TextButton disabled={pending} onClick={() => void submit(alternative.onConfirm)}>
              {alternative.label}
            </TextButton>
          )}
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
