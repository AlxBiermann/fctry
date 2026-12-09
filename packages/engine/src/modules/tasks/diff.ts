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

/** The changed files of a worktree against its merge base, tracked first, then untracked. */
export async function diffFiles(
  worktree: string,
  task: Task,
  project: Project,
): Promise<{ mergeBase: string; files: DiffFileEntry[] }> {
  const base = await mergeBase(worktree, baseRefOf(task, project));
  const common = ["diff", "--no-color", "--no-ext-diff", "--no-renames", "-z"];
  const statuses = splitZ(await gitOk(worktree, [...common, "--name-status", base]));
  const numstat = splitZ(await gitOk(worktree, [...common, "--numstat", base]));
  const counts = new Map<string, { added: number; removed: number; binary: boolean }>();
  for (const entry of numstat) {
    const [added = "0", removed = "0", ...rest] = entry.split("\t");
    const binary = added === "-";
    counts.set(rest.join("\t"), {
      added: binary ? 0 : Number(added),
      removed: binary ? 0 : Number(removed),
      binary,
    });
  }
  const files: DiffFileEntry[] = [];
  for (let index = 0; index + 1 < statuses.length; index += 2) {
    const status = (statuses[index] ?? "M").charAt(0);
    const path = statuses[index + 1] ?? "";
    const count = counts.get(path) ?? { added: 0, removed: 0, binary: false };
    files.push({ path, status, ...count });
  }
  for (const path of await untrackedFiles(worktree)) {
    const scan = await scanFile(join(worktree, path));
    files.push({ path, status: "?", added: scan.lines, removed: 0, binary: scan.binary });
  }
  return { mergeBase: base, files };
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
    const { mergeBase: base, files } = await diffFiles(worktree, task, project);
    const entry = files.find((file) => file.path === path);
    if (entry === undefined) {
      throw new FctryError("not_found", `${path} is not changed in ${task.id}`);
    }
    const args =
      entry.status === "?"
        ? ["diff", "--no-color", "--no-ext-diff", "--no-index", "--", "/dev/null", path]
        : ["diff", "--no-color", "--no-ext-diff", "--no-renames", base, "--", path];
    const result = await git(worktree, args);
    // `--no-index` exits 1 when the files differ, which an untracked file always does.
    if (result.code > 1) throw new FctryError("conflict", result.stderr.trim());
    const diff = result.stdout;
    const lines = diff === "" ? 0 : diff.split("\n").length - (diff.endsWith("\n") ? 1 : 0);
    return { path, diff, lines };
  }),
];
