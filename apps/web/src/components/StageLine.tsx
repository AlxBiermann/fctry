import styles from "./StageLine.module.css";

export interface StageLineStage {
  id: string;
  title: string;
}

export interface StageLineProps {
  stages: readonly StageLineStage[];
  /** Id of the stage the task is in. */
  current: string;
}

type Position = "passed" | "current" | "later";

const POSITION_WORDS: Readonly<Record<Position, string>> = {
  passed: "passed",
  current: "current stage",
  later: "not reached",
};

/** The stages of a process as a horizontal trail: passed nodes filled, the current one a bar. */
export function StageLine({ stages, current }: StageLineProps) {
  const at = stages.findIndex((stage) => stage.id === current);
  return (
    <ol role="list" aria-label="Stages" className={styles.line}>
      {stages.map((stage, index) => {
        const position: Position = index < at ? "passed" : index === at ? "current" : "later";
        return (
          <li
            key={stage.id}
            className={styles.stage}
            data-p={position}
            aria-current={position === "current" ? "step" : undefined}
          >
            <span className={styles.track} aria-hidden="true">
              <span className={styles.node} />
            </span>
            <span className={styles.title} title={stage.title}>
              {stage.title}
              <span className="visually-hidden">, {POSITION_WORDS[position]}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
