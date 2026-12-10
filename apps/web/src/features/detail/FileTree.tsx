import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { cx } from "../../components/index.ts";
import { rowsOf, type TreeNode } from "./fileTree.ts";
import styles from "./FileTree.module.css";

/** git's status letters in words. */
export const STATUS_WORDS: Readonly<Partial<Record<string, string>>> = {
  A: "added",
  M: "modified",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "type changed",
  "?": "untracked",
};

export interface FileTreeProps {
  nodes: readonly TreeNode[];
  /** The file whose diff is at the top of the page. */
  current: string | null;
  /** A file row was chosen: bring its diff into view. */
  onSelect: (path: string) => void;
}

interface RowProps {
  node: TreeNode;
  level: number;
  open: boolean;
  current: boolean;
  tabbable: boolean;
  onActivate: (node: TreeNode) => void;
  onFocus: (path: string) => void;
}

// Memoised: when the page scrolls to another file, only the two rows that change are drawn again.
const Row = memo(function Row(props: RowProps) {
  const { node, level, open, current, tabbable, onActivate, onFocus } = props;
  return (
    <div
      role="treeitem"
      className={styles.row}
      style={{ "--level": level - 1 } as CSSProperties}
      data-path={node.path}
      title={node.path}
      aria-level={level}
      aria-expanded={node.kind === "dir" ? open : undefined}
      aria-current={current ? "location" : undefined}
      tabIndex={tabbable ? 0 : -1}
      onClick={() => {
        onActivate(node);
      }}
      onFocus={() => {
        onFocus(node.path);
      }}
    >
      <span
        className={styles.caret}
        data-dir={node.kind === "dir" ? (open ? "open" : "closed") : undefined}
        aria-hidden="true"
      />
      <span className={cx("mono", styles.name)} data-kind={node.kind}>
        {node.name}
      </span>
      {node.kind === "file" ? (
        <span className={cx("mono", styles.status)}>
          {node.entry.status}
          <span className="visually-hidden">, {STATUS_WORDS[node.entry.status] ?? "changed"}</span>
        </span>
      ) : null}
    </div>
  );
});

/**
 * The changed files as a tree with the WAI-ARIA tree keys: arrows move, Right and Left open and
 * close a directory, Enter brings a file's diff into view. One row is in the tab order.
 */
export function FileTree({ nodes, current, onSelect }: FileTreeProps) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const [active, setActive] = useState<string | null>(null);
  const tree = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => rowsOf(nodes, closed), [nodes, closed]);
  const focusPath = rows.some((row) => row.node.path === active)
    ? active
    : (rows[0]?.node.path ?? null);

  const toggle = useCallback((path: string) => {
    setClosed((before) => {
      const next = new Set(before);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }, []);

  const activate = useCallback(
    (node: TreeNode) => {
      if (node.kind === "dir") toggle(node.path);
      else onSelect(node.path);
    },
    [toggle, onSelect],
  );

  function rowElement(path: string): HTMLElement | null {
    return tree.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`) ?? null;
  }

  // The row of the file being read stays inside the tree's own scroll box. The page is never
  // scrolled for it: that would fight the reader.
  useEffect(() => {
    const box = tree.current;
    const row = current === null ? null : rowElement(current);
    if (box === null || row === null) return;
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
  }, [current]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const from = event.target instanceof HTMLElement ? event.target.dataset.path : undefined;
    const index = rows.findIndex((row) => row.node.path === from);
    const row = rows[index];
    if (row === undefined) return;
    const { node, level } = row;
    let target: number | null = null;
    switch (event.key) {
      case "ArrowDown":
        target = index + 1;
        break;
      case "ArrowUp":
        target = index - 1;
        break;
      case "Home":
        target = 0;
        break;
      case "End":
        target = rows.length - 1;
        break;
      case "ArrowRight":
        if (node.kind !== "dir") return;
        if (closed.has(node.path)) toggle(node.path);
        else target = index + 1;
        break;
      case "ArrowLeft":
        if (node.kind === "dir" && !closed.has(node.path)) toggle(node.path);
        else target = rows.findLastIndex((other, at) => at < index && other.level < level);
        break;
      case "Enter":
      case " ":
        activate(node);
        break;
      default:
        return;
    }
    event.preventDefault();
    const next = target === null ? undefined : rows[target];
    if (next !== undefined) rowElement(next.node.path)?.focus();
  }

  return (
    <div
      ref={tree}
      role="tree"
      aria-label="Changed files"
      className={styles.tree}
      onKeyDown={onKeyDown}
    >
      {rows.map(({ node, level }) => (
        <Row
          key={node.path}
          node={node}
          level={level}
          open={node.kind === "dir" && !closed.has(node.path)}
          current={node.path === current}
          tabbable={node.path === focusPath}
          onActivate={activate}
          onFocus={setActive}
        />
      ))}
    </div>
  );
}
