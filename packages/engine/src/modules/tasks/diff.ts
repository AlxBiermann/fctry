import { existsSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { FctryError } from "@fctry/core";
import type { DiffFileEntry, Project, Task } from "@fctry/core";
import { baseRefOf, currentChangeKey, load } from "../../flow.ts";
import { git, gitOk, mergeBase, untrackedFiles } from "../../git.ts";
import type { Handler } from "../../types.ts";
import { handle } from "./handle.ts";

function splitZ(text: string): string[] {
  return text.split("\0").filter((part) => part !== "");
}

/** Whether the first 8000 bytes hold a NUL (git's binary heuristic), and the file's line count. */
async function scanFile(path: string): Promise<{ binary: boolean; lines: number }> {
  const handle = await open(path, "r");
  try {
    const content = await handle.readFile();
    if (content.subarray(0, 8000).includes(0)) return { binary: true, lines: 0 };
    if (content.length === 0) return { binary: false, lines: 0 };
    let lines = 0;
    for (const byte of content) if (byte === 10) lines += 1;
    return { binary: false, lines: content.at(-1) === 10 ? lines : lines + 1 };
  } finally {
    await handle.close();
  }
}

function worktreeOf(task: Task): string | null {
  return task.worktree_path !== null && existsSync(task.worktree_path) ? task.worktree_path : null;
}

const DIFF_ARGS = ["diff", "--no-color", "--no-ext-diff", "--no-renames", "-z"];

/** `git diff --numstat` against the merge base, by path. */
async function numstat(
  worktree: string,
  baseRef: string,
): Promise<Map<string, { added: number; removed: number; binary: boolean }>> {
  const out = await gitOk(worktree, [...DIFF_ARGS, "--numstat", "--merge-base", baseRef]);
  const counts = new Map<string, { added: number; removed: number; binary: boolean }>();
  for (const entry of splitZ(out)) {
    const [added = "0", removed = "0", ...rest] = entry.split("\t");
    const binary = added === "-";
    counts.set(rest.join("\t"), {
      added: binary ? 0 : Number(added),
      removed: binary ? 0 : Number(removed),
      binary,
    });
  }
  return counts;
}

/** Untracked, non-ignored files as diff entries (every line added). */
async function untrackedEntries(worktree: string): Promise<DiffFileEntry[]> {
  return Promise.all(
    (await untrackedFiles(worktree)).map(async (path) => {
      const scan = await scanFile(join(worktree, path));
      return { path, status: "?", added: scan.lines, removed: 0, binary: scan.binary };
    }),
  );
}

/** `+added -removed in files` of a worktree against its merge base (two git calls, in parallel). */
export async function diffCounts(
  worktree: string,
  baseRef: string,
): Promise<{ added: number; removed: number; files: number }> {
  const [tracked, untracked] = await Promise.all([
    numstat(worktree, baseRef),
    untrackedEntries(worktree),
  ]);
  const entries = [...tracked.values(), ...untracked];
  return {
    added: entries.reduce((sum, entry) => sum + entry.added, 0),
    removed: entries.reduce((sum, entry) => sum + entry.removed, 0),
    files: entries.length,
  };
}

/** The changed files of a worktree against its merge base, tracked first, then untracked. */
export async function diffFiles(
  worktree: string,
  task: Task,
  project: Project,
): Promise<{ mergeBase: string; files: DiffFileEntry[] }> {
  const baseRef = baseRefOf(task, project);
  const [base, statusOut, counts, untracked] = await Promise.all([
    mergeBase(worktree, baseRef),
    gitOk(worktree, [...DIFF_ARGS, "--name-status", "--merge-base", baseRef]),
    numstat(worktree, baseRef),
    untrackedEntries(worktree),
  ]);
  const statuses = splitZ(statusOut);
  const files: DiffFileEntry[] = [];
  for (let index = 0; index + 1 < statuses.length; index += 2) {
    const status = (statuses[index] ?? "M").charAt(0);
    const path = statuses[index + 1] ?? "";
    const count = counts.get(path) ?? { added: 0, removed: 0, binary: false };
    files.push({ path, status, ...count });
  }
  return { mergeBase: base, files: [...files, ...untracked] };
}

/**
 * The unified diff of one path against the merge base; null when the path is not changed. Two git
 * calls for a tracked file and none over the other files, so a page that reads many files one by
 * one stays cheap. `:(literal)` keeps a `*` in the path from matching other files.
 */
async function fileDiff(worktree: string, baseRef: string, path: string): Promise<string | null> {
  const spec = `:(literal)${path}`;
  const base = await mergeBase(worktree, baseRef);
  const tracked = await gitOk(worktree, [
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-renames",
    base,
    "--",
    spec,
  ]);
  if (tracked !== "") return tracked;
  // Only a path git itself lists as untracked is read from disk.
  const untracked = splitZ(
    await gitOk(worktree, ["ls-files", "--others", "--exclude-standard", "-z", "--", spec]),
  );
  if (!untracked.includes(path)) return null;
  const result = await git(worktree, [
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-index",
    "--",
    "/dev/null",
    path,
  ]);
  // `--no-index` exits 1 when the files differ, which an untracked file always does.
  if (result.code > 1) throw new FctryError("conflict", result.stderr.trim());
  return result.stdout;
}

export const diffHandlers: [string, Handler][] = [
  handle("diff.files", async ({ id }, { engine }) => {
    const { task, project } = load(engine, id);
    const worktree = worktreeOf(task);
    if (worktree === null) {
      return {
        worktree: false,
        removed: task.worktree_path !== null,
        mergeBase: null,
        changeKey: null,
        files: [],
      };
    }
    const { mergeBase: base, files } = await diffFiles(worktree, task, project);
    return {
      worktree: true,
      removed: false,
      mergeBase: base,
      changeKey: await currentChangeKey(task, project),
      files,
    };
  }),
  handle("diff.file", async ({ id, path }, { engine }) => {
    const { task, project } = load(engine, id);
    const worktree = worktreeOf(task);
    if (worktree === null) throw new FctryError("not_found", "This task has no worktree yet.");
    const diff = await fileDiff(worktree, baseRefOf(task, project), path);
    if (diff === null) throw new FctryError("not_found", `${path} is not changed in ${task.id}`);
    const lines = diff === "" ? 0 : diff.split("\n").length - (diff.endsWith("\n") ? 1 : 0);
    return { path, diff, lines };
  }),
];
