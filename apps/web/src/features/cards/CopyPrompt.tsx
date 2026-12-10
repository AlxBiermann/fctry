import { TextButton } from "../../components/index.ts";
import type { OnCardAction } from "./types.ts";

export interface CopyPromptProps {
  taskId: string;
  /** The launcher of the button it stands beside: `start` for `Start`, `continue` for `Continue task`. */
  launcher: "start" | "continue";
  onAction?: OnCardAction | undefined;
}

/** `Copy prompt` beside `Start` or `Continue task`: asks for the launcher's prompt, not a launch. */
export function CopyPrompt({ taskId, launcher, onAction }: CopyPromptProps) {
  return (
    <TextButton onClick={() => onAction?.(taskId, { type: "copy-prompt", launcher })}>
      Copy prompt
    </TextButton>
  );
}
