import { Segments } from "../../components/index.ts";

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
    <Segments
      label="Process"
      options={processes.map(({ ref, title }) => ({ id: ref, label: title }))}
      value={value}
      onChange={onChange}
    />
  );
}
