import styles from "./ProcessControl.module.css";

export interface ProcessControlProps {
  processes: readonly { ref: string; title: string }[];
  value: string;
  onChange?: ((ref: string) => void) | undefined;
}

/** Segmented control over the processes of an area (`Maintain`, `Improve`). */
export function ProcessControl({ processes, value, onChange }: ProcessControlProps) {
  return (
    <div role="group" aria-label="Process" className={styles.control}>
      {processes.map((process) => (
        <button
          key={process.ref}
          type="button"
          className={styles.segment}
          aria-pressed={process.ref === value}
          onClick={() => {
            if (process.ref !== value) onChange?.(process.ref);
          }}
        >
          {process.title}
        </button>
      ))}
    </div>
  );
}
