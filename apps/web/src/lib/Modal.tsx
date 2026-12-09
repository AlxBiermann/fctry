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
  wide?: boolean;
  children: ReactNode;
}

/** A modal dialog with a title, one sentence and its content. `Esc` and `Close` dismiss it. */
export function Modal({ title, sentence, onSubmit, onClose, buttons, wide, children }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const sentenceId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null || dialog.open) return;
    dialog.showModal();
  }, []);

  function submit(event: SubmitEvent) {
    event.preventDefault();
    onSubmit?.();
  }

  return (
    <dialog
      ref={ref}
      className={cx(styles.dialog, wide === true && styles.wide)}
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
        {children}
        <div className={styles.buttons}>
          {buttons}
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
