import { useEffect, useId, useRef, type ReactNode, type SubmitEvent } from "react";
import { TextButton, cx } from "../components/index.ts";
import styles from "./Modal.module.css";

export interface ModalProps {
  title: string;
  /** One sentence under the title: what the dialog does. */
  sentence: ReactNode;
  /** A form submits through this; without it the dialog only shows its content. */
  onSubmit?: () => void;
  onClose: () => void;
  /** The primary button(s); `Close` follows them. */
  buttons?: ReactNode;
  /** A submitted action still owns the draft. Block dismissal and repeat submissions. */
  busy?: boolean;
  wide?: boolean;
  /**
   * A confirmation of something that cannot be undone: the dismiss button reads `Cancel` and takes
   * the focus when the dialog opens, so `Enter` or `Space` right away dismisses instead of confirming.
   */
  cancelFirst?: boolean;
  children: ReactNode;
}

/** A modal dialog with a title, one sentence and its content. `Esc` and `Close` dismiss it. */
export function Modal({
  title,
  sentence,
  onSubmit,
  onClose,
  buttons,
  busy = false,
  wide,
  cancelFirst = false,
  children,
}: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const sentenceId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null || dialog.open) return;
    dialog.showModal();
    // `showModal` focuses the first control, which may be the confirming button.
    if (cancelFirst) dialog.querySelector<HTMLButtonElement>("[data-dismiss]")?.focus();
  }, [cancelFirst]);

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!busy) onSubmit?.();
  }

  return (
    <dialog
      ref={ref}
      className={cx(styles.dialog, wide === true && styles.wide)}
      aria-labelledby={titleId}
      aria-describedby={sentenceId}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={onClose}
    >
      <form className={styles.form} onSubmit={submit} noValidate>
        <h2 id={titleId} className={styles.title}>
          {title}
        </h2>
        <p id={sentenceId} className={styles.sentence}>
          {sentence}
        </p>
        {children}
        <div className={styles.buttons}>
          {buttons}
          <TextButton
            data-dismiss=""
            disabled={busy}
            onClick={() => {
              ref.current?.close();
            }}
          >
            {cancelFirst ? "Cancel" : "Close"}
          </TextButton>
        </div>
      </form>
    </dialog>
  );
}
