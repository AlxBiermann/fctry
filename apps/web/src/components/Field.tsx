import {
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { cx } from "./cx.ts";
import styles from "./Field.module.css";

/** Attributes a {@link Field} hands to its control so label, hint and error are announced. */
export interface FieldControlProps {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
}

export interface FieldProps {
  label: string;
  hint?: ReactNode;
  /** What is wrong and how to fix it. */
  error?: string;
  children: (control: FieldControlProps) => ReactNode;
}

/** A labelled form control with an optional hint and error line. */
export function Field({ label, hint, error, children }: FieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint === undefined ? null : hintId, error === undefined ? null : errorId]
    .filter((part) => part !== null)
    .join(" ");
  const control: FieldControlProps = { id };
  if (describedBy !== "") control["aria-describedby"] = describedBy;
  if (error !== undefined) control["aria-invalid"] = true;
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      {children(control)}
      {hint === undefined ? null : (
        <p id={hintId} className={styles.hint}>
          {hint}
        </p>
      )}
      {error === undefined ? null : (
        <p id={errorId} className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}

/** A text input. Set `machine` for paths, branches and commands. */
export function Input({
  className,
  machine = false,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { machine?: boolean }) {
  return (
    <input
      {...rest}
      className={cx(styles.control, machine && "mono", machine && styles.machine, className)}
    />
  );
}

export function Textarea({
  className,
  machine = false,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { machine?: boolean }) {
  return (
    <textarea
      {...rest}
      className={cx(
        styles.control,
        styles.textarea,
        machine && "mono",
        machine && styles.machine,
        className,
      )}
    />
  );
}

export function Select({ className, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={styles.selectWrap}>
      <select {...rest} className={cx(styles.control, styles.select, className)} />
    </span>
  );
}
