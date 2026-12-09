import { stageOf, type TaskDetail } from "@fctry/core";

/** What a human can do from the detail header. */
export type DetailAction =
  "start" | "pause" | "continue" | "approve-spec" | "post-review" | "retry" | "override" | "cancel";

/** The header buttons for the task's state: one primary action and the text buttons beside it. */
export interface DetailActions {
  primary: DetailAction | null;
  others: DetailAction[];
}

export function actionLabel(action: DetailAction, task: TaskDetail): string {
  switch (action) {
    case "start":
      return task.kind === "build" ? "Start build" : "Start";
    case "pause":
      return "Pause task";
    case "continue":
      return "Continue task";
    case "approve-spec":
      return "Approve spec";
    case "post-review":
      return "Post review";
    case "retry":
      return "Send back to build";
    case "override":
      return "Override and advance";
    case "cancel":
      return "Cancel task";
  }
}

/** What the note dialog of an action asks; actions without an entry run at once. */
export interface NotePrompt {
  sentence: string;
  label: string;
  required: boolean;
}

export const NOTE_PROMPTS: Readonly<Partial<Record<DetailAction, NotePrompt>>> = {
  pause: {
    sentence: "The task keeps its stage. The next agent reads this summary when it continues.",
    label: "Handover summary",
    required: true,
  },
  retry: {
    sentence:
      "The task goes back to its agent stage with your note as feedback, and the count of review rounds starts again.",
    label: "Note for the agent",
    required: true,
  },
  override: {
    sentence:
      "The task moves to its next stage without checking the guards. The note is kept in its activity.",
    label: "Why the guards are overridden",
    required: true,
  },
  cancel: {
    sentence:
      "The task stops for good. Its worktree is removed when it is clean; the branch stays.",
    label: "Note (optional)",
    required: false,
  },
};

/** The header actions by state, as the spec's task detail section lists them. */
export function actionsOf(task: TaskDetail): DetailActions {
  if (task.status === "needs_human") return { primary: "retry", others: ["override", "cancel"] };
  if (task.status === "paused") return { primary: "continue", others: [] };
  if (task.status !== "active") return { primary: null, others: [] };

  const stage = stageOf(task.process, task.stage);
  if (stage === null || stage.terminal === true) return { primary: null, others: [] };
  if (stage.driver === "human") {
    if (task.process.stages[0]?.id === stage.id) return { primary: "start", others: [] };
    if (stage.card === "spec") return { primary: "approve-spec", others: [] };
    if (stage.card === "findings") return { primary: "post-review", others: [] };
    return { primary: null, others: [] };
  }
  if (task.stale) return { primary: "continue", others: [] };
  return { primary: "pause", others: [] };
}
