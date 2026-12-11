import styles from "./Segments.module.css";

export interface SegmentsProps<T extends string> {
  /** Names the group for assistive technology. */
  label: string;
  options: readonly { id: T; label: string }[];
  value: T;
  onChange?: ((id: T) => void) | undefined;
}

/** Drawn like tabs, but each option is a toggle button: the pressed one is the chosen option. */
export function Segments<T extends string>({ label, options, value, onChange }: SegmentsProps<T>) {
  return (
    <div role="group" aria-label={label} className={styles.control}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          className={styles.segment}
          aria-pressed={option.id === value}
          onClick={() => {
            if (option.id !== value) onChange?.(option.id);
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
