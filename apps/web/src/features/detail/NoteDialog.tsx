import { useEffect, useId, useRef, useState, type SubmitEvent } from "react";
import { Button, Field, TextButton, Textarea } from "../../components/index.ts";
import styles from "./NoteDialog.module.css";

export interface NoteDialogProps {
  /** The action's name, used as the dialog title and its confirm button. */
  title: string;
  sentence: string;
  /** The note field; without it the dialog only confirms the action. */
  note?: { label: string; required: boolean } | undefined;
  onConfirm: (note: string | null) => void;
  onClose: () => void;
}

/**
 * A modal that confirms an action, asking for a note first when the action takes one. `Esc` and
 * `Close` dismiss it.
 */
export function NoteDialog({ title, sentence, note: field, onConfirm, onClose }: NoteDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const sentenceId = useId();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null || dialog.open) return;
    dialog.showModal();
  }, []);

  function submit(event: SubmitEvent) {
    event.preventDefault();
    const text = note.trim();
    if (field?.required === true && text === "") {
      setError(
        `${field.label} is required. Write one sentence, then ${title.toLowerCase()} again.`,
      );
      return;
    }
    onConfirm(text === "" ? null : text);
  }

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={sentenceId}
      onClose={onClose}
    >
      <form className={styles.form} onSubmit={submit} noValidate>
        <h2 id={titleId} className={styles.title}>
          {title}
        </h2>
        <p id={sentenceId} className={styles.sentence}>
          {sentence}
        </p>
        {field === undefined ? null : (
          <Field label={field.label} {...(error === null ? {} : { error })}>
            {(control) => (
              <Textarea
                {...control}
                rows={4}
                required={field.required}
                autoFocus
                value={note}
                onChange={(event) => {
                  setNote(event.target.value);
                  setError(null);
                }}
              />
            )}
          </Field>
        )}
        <div className={styles.buttons}>
          <Button type="submit" autoFocus={field === undefined}>
            {title}
          </Button>
          <TextButton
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
