import styles from "./ProcessControl.module.css";

export interface ProcessControlProps {
  processes: readonly { ref: string; title: string }[];
  value: string;
  onChange?: ((ref: string) => void) | undefined;
}

/**
 * Switch between the processes of an area (`Build` and `Fix`, `Maintain` and `Improve`). Drawn like tabs, but each
 * process is a toggle button that reloads the board: the pressed one is the shown process.
 */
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
