import { useId } from "react";
import { Segments } from "../../components/index.ts";
import type { BoardGrouping } from "./maintain.ts";
import styles from "./MaintainControls.module.css";

/** What `Mergeable only` keeps, said once for the switch and once in the board's count. */
export const MERGEABLE_RULE =
  "in Inbox or Mergeable with passing checks, an up-to-date branch and no reported blockers";

const GROUPINGS: readonly { id: BoardGrouping; label: string }[] = [
  { id: "stage", label: "Stage" },
  { id: "dependency", label: "Dependency" },
];

export interface MaintainControlsProps {
  mergeableOnly: boolean;
  onMergeableOnlyChange: (on: boolean) => void;
  grouping: BoardGrouping;
  onGroupingChange: (grouping: BoardGrouping) => void;
}

/** The Maintain board's `Mergeable only` switch and its `Group by` choice of stage or dependency. */
export function MaintainControls({
  mergeableOnly,
  onMergeableOnlyChange,
  grouping,
  onGroupingChange,
}: MaintainControlsProps) {
  const id = useId();
  return (
    <div className={styles.controls}>
      <div className={styles.check}>
        <input
          id={id}
          type="checkbox"
          checked={mergeableOnly}
          aria-describedby={`${id}-rule`}
          onChange={(event) => {
            onMergeableOnlyChange(event.currentTarget.checked);
          }}
        />
        <label htmlFor={id}>Mergeable only</label>
        <span id={`${id}-rule`} className="visually-hidden">
          Shows only updates {MERGEABLE_RULE}.
        </span>
      </div>
      <div className={styles.grouping}>
        <span aria-hidden="true">Group by</span>
        <Segments
          label="Group by"
          options={GROUPINGS}
          value={grouping}
          onChange={onGroupingChange}
        />
      </div>
    </div>
  );
}
