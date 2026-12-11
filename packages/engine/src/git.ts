import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { FctryError } from "@fctry/core";

export interface GitResult {
  stdout: string;
  stderr: string;
  code: number;
}

/** Large diffs must fit: 256 MB of output. More is refused, not cut off. */
export const MAX_BUFFER = 256 * 1024 * 1024;

/** Runs `git <args>` in `cwd`; never throws for a non-zero exit (see `code`). */
export function git(cwd: string, args: string[]): Promise<GitResult> {
  const { promise, resolve, reject } = Promise.withResolvers<GitResult>();
  execFile(
    "git",
    args,
    {
      cwd,
      maxBuffer: MAX_BUFFER,
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    },
    (error, stdout, stderr) => {
      if (error === null) resolve({ stdout, stderr, code: 0 });
      else if (typeof error.code === "number") resolve({ stdout, stderr, code: error.code });
      else reject(error);
    },
  );
  return promise;
}

/** `git <args>` in `cwd` with stdout as bytes; null when git exits non-zero or writes more than `MAX_BUFFER`. */
export function gitBytes(cwd: string, args: string[]): Promise<Buffer<ArrayBuffer> | null> {
  const { promise, resolve, reject } = Promise.withResolvers<Buffer<ArrayBuffer> | null>();
  execFile(
    "git",
    args,
    {
      cwd,
      maxBuffer: MAX_BUFFER,
      encoding: "buffer",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    },
    (error, stdout) => {
      if (error === null) resolve(stdout);
      else if (
        typeof error.code === "number" ||
        error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
      ) {
        resolve(null);
      } else reject(error);
    },
  );
  return promise;
}

/** `git <args>` that must succeed; a failure is `conflict` with git's stderr. */
export async function gitOk(cwd: string, args: string[]): Promise<string> {
  const result = await git(cwd, args);
  if (result.code !== 0) {
    const message = result.stderr.trim() || `git ${args.join(" ")} exited ${String(result.code)}`;
    throw new FctryError("conflict", message);
  }
  return result.stdout;
}

/** `git merge-base <baseRef> HEAD` in the worktree. */
export async function mergeBase(worktree: string, baseRef: string): Promise<string> {
  return (await gitOk(worktree, ["merge-base", baseRef, "HEAD"])).trim();
}

/** The commit `HEAD` points at. */
export async function head(worktree: string): Promise<string> {
  return (await gitOk(worktree, ["rev-parse", "HEAD"])).trim();
}

/** The checked-out branch; null when `HEAD` is detached. */
export async function currentBranch(worktree: string): Promise<string | null> {
  const result = await git(worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return result.code === 0 ? result.stdout.trim() : null;
}

/** Whether the worktree has uncommitted changes or untracked files. */
export async function isDirty(worktree: string): Promise<boolean> {
  return (await gitOk(worktree, ["status", "--porcelain"])).trim() !== "";
}

function splitZ(text: string): string[] {
  return text.split("\0").filter((part) => part !== "");
}

/** Untracked files that are not ignored, sorted, repo-relative. */
export async function untrackedFiles(worktree: string): Promise<string[]> {
  const out = await gitOk(worktree, ["ls-files", "--others", "--exclude-standard", "-z"]);
  return splitZ(out).sort();
}

/**
 * The change key: sha256 over `git diff --no-color --no-ext-diff <merge-base>` followed by one
 * line `<path>\t<git hash-object>` per untracked, non-ignored path, sorted. Null without a
 * worktree.
 */
export async function changeKey(worktree: string | null, baseRef: string): Promise<string | null> {
  if (worktree === null) return null;
  const base = await mergeBase(worktree, baseRef);
  const diff = await gitOk(worktree, ["diff", "--no-color", "--no-ext-diff", base]);
  const untracked = await untrackedFiles(worktree);
  const hash = createHash("sha256").update(diff);
  if (untracked.length > 0) {
    const objects = (await gitOk(worktree, ["hash-object", "--", ...untracked])).trim().split("\n");
    untracked.forEach((path, index) => {
      hash.update(`${path}\t${objects[index] ?? ""}\n`);
    });
  }
  return hash.digest("hex");
}

/** Paths changed vs the merge base (tracked diff + untracked non-ignored), sorted, repo-relative. */
export async function changedFiles(worktree: string, baseRef: string): Promise<string[]> {
  const base = await mergeBase(worktree, baseRef);
  const tracked = splitZ(
    await gitOk(worktree, [
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-renames",
      "--name-only",
      "-z",
      base,
    ]),
  );
  return [...new Set([...tracked, ...(await untrackedFiles(worktree))])].sort();
}

/** The repository's top-level directory; null when `path` is not inside a git repository. */
export async function topLevel(path: string): Promise<string | null> {
  try {
    const result = await git(path, ["rev-parse", "--show-toplevel"]);
    return result.code === 0 ? result.stdout.trim() : null;
  } catch {
    return null;
  }
}

/** The default branch: `origin/HEAD`'s target, else the checked-out branch, else `main`. */
export async function defaultBranch(repo: string): Promise<string> {
  const remote = await git(repo, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "refs/remotes/origin/HEAD",
  ]);
  if (remote.code === 0 && remote.stdout.trim() !== "") {
    return remote.stdout.trim().replace(/^origin\//, "");
  }
  return (await currentBranch(repo)) ?? "main";
}
