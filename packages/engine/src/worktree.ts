import { basename, dirname, join } from "node:path";
import { taskBranch } from "@fctry/core";
import type { WorktreeMode } from "@fctry/core";
import { git, gitOk } from "./git.ts";

/** Where a task's worktree lives: `<dirname(repo)>/<basename(repo)>-worktrees/<taskId>`. */
export function worktreePath(repoPath: string, taskId: string): string {
  return join(dirname(repoPath), `${basename(repoPath)}-worktrees`, taskId);
}

export interface CreatedWorktree {
  path: string;
  branch: string | null;
  baseRef: string;
}

/**
 * `git -C <repo> worktree add [-b <branch> | --detach] <path> <default_branch>`; a git failure is
 * `conflict` with git's stderr.
 */
export async function createWorktree(opts: {
  repoPath: string;
  defaultBranch: string;
  taskId: string;
  title: string;
  mode: Exclude<WorktreeMode, "none">;
}): Promise<CreatedWorktree> {
  const path = worktreePath(opts.repoPath, opts.taskId);
  const branch = opts.mode === "branch" ? taskBranch(opts.taskId, opts.title) : null;
  const how = branch === null ? ["--detach"] : ["-b", branch];
  await gitOk(opts.repoPath, ["worktree", "add", ...how, path, opts.defaultBranch]);
  return { path, branch, baseRef: opts.defaultBranch };
}

/**
 * `git -C <repo> worktree remove <path>` without `--force`. Returns git's refusal (for example a
 * dirty worktree) as text; null when the worktree was removed.
 */
export async function removeWorktree(repoPath: string, path: string): Promise<string | null> {
  const result = await git(repoPath, ["worktree", "remove", path]);
  if (result.code === 0) return null;
  return result.stderr.trim() || `git worktree remove exited ${String(result.code)}`;
}
