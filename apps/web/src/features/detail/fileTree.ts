import type { DiffFileEntry } from "@fctry/core";

export interface TreeDir {
  kind: "dir";
  /** Repo-relative path of the directory; the row's identity. */
  path: string;
  /** What the row shows: one segment, or several when the directories between hold nothing else. */
  name: string;
  children: TreeNode[];
}

export interface TreeFile {
  kind: "file";
  path: string;
  name: string;
  entry: DiffFileEntry;
}

export type TreeNode = TreeDir | TreeFile;

/** A visible row of the tree; `level` starts at 1. */
export interface TreeRow {
  node: TreeNode;
  level: number;
}

interface Draft {
  dirs: Map<string, Draft>;
  files: TreeFile[];
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function nodesOf(draft: Draft, prefix: string): TreeNode[] {
  const dirs = [...draft.dirs]
    .sort(([a], [b]) => byName(a, b))
    .map(([segment, child]): TreeDir => {
      // A chain of directories that hold nothing but the next one is a single row.
      let name = segment;
      let at = child;
      while (at.files.length === 0 && at.dirs.size === 1) {
        const only = at.dirs.entries().next().value;
        if (only === undefined) break;
        name += `/${only[0]}`;
        at = only[1];
      }
      const path = `${prefix}${name}`;
      return { kind: "dir", path, name, children: nodesOf(at, `${path}/`) };
    });
  return [...dirs, ...draft.files.sort((a, b) => byName(a.name, b.name))];
}

/** The changed files as a directory tree: directories before files, each sorted by name. */
export function buildTree(files: readonly DiffFileEntry[]): TreeNode[] {
  const root: Draft = { dirs: new Map(), files: [] };
  for (const entry of files) {
    const segments = entry.path.split("/");
    const name = segments.pop() ?? entry.path;
    let at = root;
    for (const segment of segments) {
      let next = at.dirs.get(segment);
      if (next === undefined) {
        next = { dirs: new Map(), files: [] };
        at.dirs.set(segment, next);
      }
      at = next;
    }
    at.files.push({ kind: "file", path: entry.path, name, entry });
  }
  return nodesOf(root, "");
}

/** The files in the order the tree lists them, which is the order their diffs are stacked in. */
export function filesOf(nodes: readonly TreeNode[]): DiffFileEntry[] {
  return nodes.flatMap((node) => (node.kind === "file" ? [node.entry] : filesOf(node.children)));
}

/** The rows to draw: every node whose ancestors are all open. */
export function rowsOf(
  nodes: readonly TreeNode[],
  closed: ReadonlySet<string>,
  level = 1,
): TreeRow[] {
  return nodes.flatMap((node): TreeRow[] =>
    node.kind === "dir" && !closed.has(node.path)
      ? [{ node, level }, ...rowsOf(node.children, closed, level + 1)]
      : [{ node, level }],
  );
}
