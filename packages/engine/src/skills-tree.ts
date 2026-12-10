import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** A plugin whose `skills/` directory goes into the tree. */
export interface SkillSource {
  pluginId: string;
  /** The plugin directory (holding `skills/`). */
  dir: string;
  /** The skill `skills/<pluginId>/SKILL.md` is an entry skill (the manifest's `entrySkill`). */
  entry?: boolean;
}

export interface SkillsTree {
  rebuild(): Promise<{ changed: boolean }>;
  onChange(fn: () => void): () => void;
}

/**
 * Every regular file below `dir` by relative path. Symlinks in a source are followed (`stat`),
 * so the tree only ever holds copies; in the tree itself (`follow` false) a symlink makes the
 * listing differ, which forces a rewrite.
 */
async function listFiles(dir: string, follow: boolean): Promise<Map<string, Buffer> | null> {
  const files = new Map<string, Buffer>();
  async function walk(current: string, prefix: string): Promise<boolean> {
    let names: string[];
    try {
      names = (await readdir(current)).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
      throw error;
    }
    for (const name of names) {
      const path = join(current, name);
      const info = follow ? await stat(path) : await lstat(path);
      const rel = prefix === "" ? name : `${prefix}/${name}`;
      if (info.isSymbolicLink()) return false;
      if (info.isDirectory()) {
        if (!(await walk(path, rel))) return false;
      } else if (info.isFile()) files.set(rel, await readFile(path));
    }
    return true;
  }
  return (await walk(dir, "")) ? files : null;
}

function digest(files: Map<string, Buffer>): string {
  const hash = createHash("sha256");
  for (const [path, content] of [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    hash.update(path).update("\0").update(createHash("sha256").update(content).digest());
  }
  return hash.digest("hex");
}

/**
 * The materialised skill tree at `root` (`<home>/run/skills`): `<pluginId>/<skillName>/...`
 * copied, never symlinked, from each source's `skills/` directory. `indexFile` holds the ids of
 * the sources with an entry skill as a sorted JSON array, for the CLI, which reads the home and
 * never asks the engine. A rebuild that changes neither leaves both alone; one that changes the
 * tree or the index calls the `onChange` listeners.
 */
export function createSkillsTree(
  root: string,
  indexFile: string,
  sources: () => SkillSource[] | Promise<SkillSource[]>,
  onListenerError: (error: unknown) => void,
): SkillsTree {
  const listeners = new Set<() => void>();
  let queue: Promise<unknown> = Promise.resolve();

  async function build(): Promise<{ changed: boolean }> {
    const wanted = new Map<string, Buffer>();
    const all = await sources();
    for (const source of all) {
      const files = await listFiles(join(source.dir, "skills"), true);
      for (const [path, content] of files ?? []) wanted.set(`${source.pluginId}/${path}`, content);
    }
    const entries = all
      .filter(
        (source) =>
          source.entry === true && wanted.has(`${source.pluginId}/${source.pluginId}/SKILL.md`),
      )
      .map((source) => source.pluginId)
      .sort();
    const indexText = `${JSON.stringify(entries)}\n`;

    const current = await listFiles(root, false);
    const treeChanged = current === null || digest(current) !== digest(wanted);
    if (treeChanged) {
      const staging = `${root}.staging-${String(process.pid)}`;
      await rm(staging, { recursive: true, force: true });
      await mkdir(staging, { recursive: true });
      for (const [path, content] of wanted) {
        const target = join(staging, path);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content);
      }
      await rm(root, { recursive: true, force: true });
      await rename(staging, root);
    }
    // After the tree, so an id in the index always has its skill in the tree.
    const indexChanged = (await readFile(indexFile, "utf8").catch(() => null)) !== indexText;
    if (indexChanged) {
      const staging = `${indexFile}.staging-${String(process.pid)}`;
      await mkdir(dirname(indexFile), { recursive: true });
      await writeFile(staging, indexText);
      await rename(staging, indexFile);
    }
    if (!treeChanged && !indexChanged) return { changed: false };
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        onListenerError(error);
      }
    }
    return { changed: true };
  }

  return {
    rebuild() {
      const next = queue.then(build, build);
      queue = next.catch(() => undefined);
      return next;
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
