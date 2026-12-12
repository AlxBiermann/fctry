import { constants, existsSync } from "node:fs";
import { lstat, open, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { FctryError } from "@fctry/core";
import type { DiffFileEntry, Project, Task } from "@fctry/core";
import { baseRefOf, currentChangeKey, load } from "../../flow.ts";
import { MAX_BUFFER, git, gitBytes, gitOk, mergeBase, untrackedFiles } from "../../git.ts";
import type { Engine, Handler } from "../../types.ts";
import { handle } from "./handle.ts";

function splitZ(text: string): string[] {
  return text.split("\0").filter((part) => part !== "");
}

/** Limit work across concurrent boards and file lists, not just within a single request. */
function limitConcurrency(slots: number) {
  const waiting: ((value: undefined) => void)[] = [];
  return async function run<T>(work: () => Promise<T>): Promise<T> {
    if (slots === 0) {
      const { promise, resolve } = Promise.withResolvers<undefined>();
      waiting.push(resolve);
      await promise;
    } else slots -= 1;
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next === undefined) slots += 1;
      else next(undefined);
    }
  };
}

const runCount = limitConcurrency(4);
const FILE_WORKERS = 4;
const runFileWorker = limitConcurrency(FILE_WORKERS);
const BINARY_PREFIX = 8000;

/**
 * Whether the first 8000 bytes hold a NUL (git's binary heuristic), and the file's line count.
 * Reads the prefix first and then counts in chunks of `buffer`, never the whole file at once. A
 * symlink counts as git stores it, its target text, and is never followed. Null when the file is
 * gone since git listed it.
 */
async function scanFile(
  path: string,
  buffer: Buffer,
): Promise<{ binary: boolean; lines: number } | null> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (vanished(error)) return null;
    if (!(error instanceof Error && "code" in error && error.code === "ELOOP")) throw error;
    const link = await readlink(path);
    return { binary: false, lines: link.split("\n").length - Number(link.endsWith("\n")) };
  }
  try {
    let prefixLeft = BINARY_PREFIX;
    let lines = 0;
    let partial = false;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, prefixLeft || buffer.length, null);
      if (bytesRead === 0) return { binary: false, lines: lines + Number(partial) };
      if (prefixLeft > 0) {
        if (buffer.subarray(0, bytesRead).includes(0)) return { binary: true, lines: 0 };
        prefixLeft -= bytesRead;
      }
      for (let i = 0; i < bytesRead; i++) if (buffer[i] === 10) lines += 1;
      partial = buffer[bytesRead - 1] !== 10;
    }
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
  const paths = await untrackedFiles(worktree);
  const pending = paths.entries();
  const entries: (DiffFileEntry | undefined)[] = [];
  async function worker() {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (const [index, path] of pending) {
      const scan = await scanFile(join(worktree, path), buffer);
      if (scan === null) continue;
      entries[index] = { path, status: "?", added: scan.lines, removed: 0, binary: scan.binary };
    }
  }
  // At most `FILE_WORKERS` files are open across every count and file list at once.
  const length = Math.min(FILE_WORKERS, paths.length);
  await Promise.all(Array.from({ length }, () => runFileWorker(worker)));
  // A file gone since git listed it leaves a hole.
  return entries.filter((entry): entry is DiffFileEntry => entry !== undefined);
}

/** `+added -removed in files` of a worktree against its merge base (two git calls, in parallel). */
export async function diffCounts(
  worktree: string,
  baseRef: string,
): Promise<{ added: number; removed: number; files: number }> {
  return runCount(async () => {
    const [tracked, untracked] = await Promise.all([
      numstat(worktree, baseRef),
      untrackedEntries(worktree),
    ]);
    let added = 0;
    let removed = 0;
    for (const entry of tracked.values()) {
      added += entry.added;
      removed += entry.removed;
    }
    for (const entry of untracked) added += entry.added;
    return { added, removed, files: tracked.size + untracked.length };
  });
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
  if (!(await isUntracked(worktree, path))) return null;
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

/** Whether git lists `path` itself as untracked and not ignored. */
async function isUntracked(worktree: string, path: string): Promise<boolean> {
  const untracked = splitZ(
    await gitOk(worktree, [
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      `:(literal)${path}`,
    ]),
  );
  return untracked.includes(path);
}

export type DiffSide = "old" | "new";

/**
 * The bytes of one side of a changed path: `old` at the merge base, `new` in the working tree.
 * `not_found` without a worktree, for an unchanged path, and for a side that does not exist.
 */
export async function diffBlob(
  engine: Engine,
  id: string,
  path: string,
  side: DiffSide,
): Promise<Buffer<ArrayBuffer>> {
  const { task, project } = load(engine, id);
  const worktree = worktreeOf(task);
  if (worktree === null) throw new FctryError("not_found", "This task has no worktree yet.");
  const base = await mergeBase(worktree, baseRefOf(task, project));
  const unchanged = `${path} is not changed in ${task.id}`;
  const tooLarge = `${String(MAX_BUFFER / 1024 / 1024)} MB`;
  // Only a path git itself lists as changed is read, which keeps `..` and wildcards out.
  const [letter = "", name] = splitZ(
    await gitOk(worktree, [...DIFF_ARGS, "--name-status", base, "--", `:(literal)${path}`]),
  );
  let status: string;
  if (name === path) status = letter.charAt(0);
  else if (await isUntracked(worktree, path)) status = "?";
  else throw new FctryError("not_found", unchanged);
  if (side === "old") {
    if (status === "A" || status === "?") {
      throw new FctryError("not_found", `${path} has no version at the merge base`);
    }
    // `--filters` applies smudge filters, so a Git LFS file matches the working tree.
    const bytes = await gitBytes(worktree, ["cat-file", "--filters", `${base}:${path}`]);
    if (bytes === null) {
      throw new FctryError(
        "not_found",
        `${path} at the merge base is no file or larger than ${tooLarge}`,
      );
    }
    return bytes;
  }
  if (status === "D") throw new FctryError("not_found", `${path} is deleted in the worktree`);
  const file = join(worktree, path);
  // An agent working in the worktree can remove the file between git's listing and this read.
  const info = await lstat(file).catch((error: unknown) => {
    if (vanished(error)) return null;
    throw error;
  });
  if (!info?.isFile()) throw new FctryError("not_found", unchanged);
  if (info.size > MAX_BUFFER)
    throw new FctryError("not_found", `${path} is larger than ${tooLarge}`);
  try {
    return await readFile(file);
  } catch (error) {
    if (vanished(error)) throw new FctryError("not_found", unchanged);
    throw error;
  }
}

/** Whether a file system error says the file (or a directory on its path) is gone. */
function vanished(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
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
