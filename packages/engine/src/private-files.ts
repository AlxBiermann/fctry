import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import { TASK_ID_PATTERN } from "@fctry/core";

/** POSIX modes mean nothing on Windows, and it lacks `O_NOFOLLOW` and `O_DIRECTORY`. */
const POSIX = process.platform !== "win32";
const UID = process.getuid?.();

/**
 * Opening or changing these is not ours to do: a symlink (`ELOOP`; macOS answers `ENOTDIR` for a
 * linked directory), no access, a file system without modes.
 */
const NOT_OURS: Readonly<Record<string, true>> = {
  ELOOP: true,
  ENOTDIR: true,
  EACCES: true,
  EPERM: true,
  ENOTSUP: true,
  EOPNOTSUPP: true,
  EROFS: true,
};

/**
 * Sets 0700 on a directory or 0600 on a file through one descriptor opened without following a
 * symlink, so the checked object is the changed one. Answers false, changing nothing, for what
 * the user set up and fctry must not change: a symlink (the user's choice of location), another
 * user's object, a non-regular file, a file with another hard link (maybe a user's file
 * elsewhere), or a file system that keeps no modes. Restricting never stops the daemon.
 */
function restrict(path: string, directory: boolean, create: boolean): boolean {
  const kind = directory ? constants.O_DIRECTORY : constants.O_NONBLOCK;
  let fd: number;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | kind | (create ? constants.O_CREAT : 0),
      0o600,
    );
  } catch (error) {
    if (NOT_OURS[(error as NodeJS.ErrnoException).code ?? ""]) return false;
    throw error;
  }
  try {
    const info = fstatSync(fd);
    const shape = directory ? info.isDirectory() : info.isFile() && info.nlink === 1;
    if (!shape || (UID !== undefined && info.uid !== UID)) return false;
    const mode = directory ? 0o700 : 0o600;
    if ((info.mode & 0o7777) !== mode) fchmodSync(fd, mode);
    return true;
  } catch (error) {
    if (NOT_OURS[(error as NodeJS.ErrnoException).code ?? ""]) return false;
    throw error;
  } finally {
    closeSync(fd);
  }
}

/**
 * Creates a fctry-managed directory with mode 0700 (its parent must exist), or restricts an
 * existing one to its owner where that is fctry's to do (see `restrict`). Never pass the home
 * itself, which the user may share on purpose.
 */
export function ensurePrivateDir(path: string): void {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (POSIX) restrict(path, true, false);
  }
}

/**
 * Restricts an existing file to its owner (0600) where that is fctry's to do (see `restrict`); a
 * missing one is left missing unless `create`, which creates it empty with mode 0600 before
 * another writer would create it with the umask. A symlink stays as the user set it up.
 */
export function restrictPrivateFile(path: string, create = false): void {
  if (!POSIX) {
    if (create) closeSync(openSync(path, "a", 0o600));
    return;
  }
  try {
    restrict(path, false, create);
  } catch (error) {
    if (create || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/**
 * A file fctry is about to write itself (an attached artifact): missing, or a private regular
 * file of this user, restricted to 0600. Anything else (a link planted there, another user's
 * file) is refused, so the write never lands outside the home.
 */
export function requirePrivateFile(path: string): void {
  if (!POSIX) return;
  try {
    if (restrict(path, false, false)) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  throw new Error(`Not a private fctry file: ${path}`);
}

/**
 * Restricts the per-task directories and files of `transcripts/` and `artifacts/` written by
 * releases that used the umask. Symlinks, hard links and other users' entries are skipped.
 */
export function restrictExistingProofs(home: string): void {
  if (!POSIX) return;
  for (const root of ["transcripts", "artifacts"]) {
    const dir = join(home, root);
    for (const task of readdirSync(dir, { withFileTypes: true })) {
      const taskDir = join(dir, task.name);
      if (!task.isDirectory() || !TASK_ID_PATTERN.test(task.name)) continue;
      if (!restrict(taskDir, true, false)) continue;
      for (const file of readdirSync(taskDir, { withFileTypes: true })) {
        if (file.isFile()) restrict(join(taskDir, file.name), false, false);
      }
    }
  }
}
