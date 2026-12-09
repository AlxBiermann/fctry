import type { TaskDetail } from "@fctry/core";

/** The values a launcher prompt may name, from a task. */
function placeholderValues(task: TaskDetail): Record<string, string | null> {
  return {
    "task.id": task.id,
    "task.title": task.title,
    "task.branch": task.branch,
    "task.worktree": task.worktree_path,
    "project.id": task.project.id,
    "project.repoPath": task.project.repoPath,
    "pr.number": task.pr === null ? null : String(task.pr.number),
    "pr.url": task.pr?.url ?? null,
  };
}

/**
 * A launcher prompt with the task's values filled in. A placeholder the task has no value for
 * (or an unknown one) refuses the prompt with a sentence naming it.
 */
export function renderLauncherPrompt(prompt: string, task: TaskDetail): string {
  const values = placeholderValues(task);
  return prompt.replaceAll(/\{([a-zA-Z.]+)\}/g, (placeholder, key: string) => {
    const value = values[key];
    if (value === undefined || value === null) {
      throw new Error(
        `The launcher prompt uses ${placeholder}, which ${task.id} has no value for. Change the launcher on the Settings page.`,
      );
    }
    return value;
  });
}
