import { DIFF_PREVIEW_LINES, type DiffFileEntry } from "@fctry/core";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Input, TextButton } from "../../components/index.ts";
import { rpcKey } from "../../lib/rpc.ts";
import type { CommentOnChange } from "./ChangeComments.tsx";
import { DiffView } from "./DiffView.tsx";
import { FileTree, STATUS_WORDS } from "./FileTree.tsx";
import { buildTree, filesOf } from "./fileTree.ts";
import { IMAGE_ESTIMATE, ImageDiff } from "./ImageDiff.tsx";
import { imageTypeOf, readStoredImageMode, storeImageMode, type ImageMode } from "./imageDiff.ts";
import styles from "./ChangesTab.module.css";
import type { DiffFiles, FileAccess } from "./types.ts";
import { holdScroll, nearWatcher, topbarHeight, type NearWatcher } from "./viewport.ts";

export interface ChangesTabProps {
  onComment?: CommentOnChange | undefined;
  taskId: string;
  files: DiffFiles | undefined;
  /** The task is done or cancelled: a missing worktree was removed, not yet to be created. */
  finished: boolean;
  /** Reads the diff of a file; asked only for the files near the viewport. */
  access: FileAccess;
}

function counts(added: number, removed: number): string {
  return `+${String(added)} -${String(removed)}`;
}

/**
 * The height a file's diff will roughly take before it has loaded: its changed lines plus a
 * guess for hunk headers and context (git's file header lines are not shown), at the panel's
 * line height of 1.2rem and 2rem of padding.
 */
function estimatedHeight(entry: DiffFileEntry): string {
  const lines = Math.min(entry.added + entry.removed + 6, DIFF_PREVIEW_LINES);
  return `${(lines * 1.2 + 2).toFixed(1)}rem`;
}

interface FileDiffProps {
  onComment?: CommentOnChange | undefined;
  taskId: string;
  path: string;
  /** The change key the file list was read at; a diff read at a key never goes stale. */
  version: string | null;
  access: FileAccess;
  estimate: string;
}

/** The diff of one file, read when its section comes near the viewport. */
function FileDiff({ taskId, path, version, access, estimate, onComment }: FileDiffProps) {
  const diff = useQuery({
    queryKey: [...rpcKey("diff.file", { id: taskId, path }), version],
    queryFn: ({ signal }) => access.loadDiff(taskId, path, signal),
    // After the worktree changed, the old diff stays until the new one is there.
    placeholderData: keepPreviousData,
    ...(version === null ? {} : { staleTime: Infinity }),
  });
  if (diff.data !== undefined)
    return (
      <DiffView
        path={path}
        diff={diff.data.diff}
        onComment={diff.isPlaceholderData ? undefined : onComment}
      />
    );
  if (diff.isError) {
    return (
      <p className={styles.note}>
        <span>{diff.error.message}</span>
        <TextButton
          onClick={() => {
            void diff.refetch();
          }}
        >
          Load diff again
        </TextButton>
      </p>
    );
  }
  return (
    <div className={styles.loading} style={{ height: estimate }} aria-busy="true">
      Loading diff.
    </div>
  );
}

interface FileSectionProps {
  onComment?: CommentOnChange | undefined;
  taskId: string;
  entry: DiffFileEntry;
  version: string | null;
  access: FileAccess;
  open: boolean;
  watcher: NearWatcher;
  onToggle: (path: string) => void;
  /** Hands the section's element to the list, which finds the file being read with it. */
  register: (path: string, element: HTMLElement | null) => void;
  /** The tab's image comparison; undefined for a file that is no image, so it never re-renders. */
  imageMode: ImageMode | undefined;
  onImageMode: (mode: ImageMode) => void;
}

/**
 * One file on a machine panel. Its lines exist only while the section is near the viewport; away
 * from it the body is an empty block of the height it had, so the page keeps its length.
 */
const FileSection = memo(function FileSection(props: FileSectionProps) {
  const { taskId, entry, version, access, open, watcher, onToggle, register } = props;
  const { imageMode, onImageMode } = props;
  const { path } = entry;
  const root = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const bodyId = useId();
  const [view, setView] = useState<{ near: boolean; height: number | null }>({
    near: false,
    height: null,
  });
  // An SVG is text: its source diff shows until the image is asked for.
  const imageType = imageTypeOf(path);
  const [rendered, setRendered] = useState(false);
  const asImage = imageType !== null && (entry.binary || rendered);

  useEffect(() => {
    const element = root.current;
    if (element === null) return;
    register(path, element);
    const unwatch = watcher.watch(element, (near) => {
      // Leaving: the drawn height is kept, so the page stays as long without the lines.
      const drawn = near ? undefined : body.current?.offsetHeight;
      setView((before) => ({ near, height: drawn ?? before.height }));
    });
    const release = holdScroll(element);
    return () => {
      register(path, null);
      unwatch();
      release();
    };
  }, [path, watcher, register]);

  const estimate = asImage ? IMAGE_ESTIMATE : estimatedHeight(entry);
  return (
    <figure ref={root} className={styles.file} data-path={path}>
      <figcaption className={styles.caption}>
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          onClick={() => {
            onToggle(path);
          }}
        >
          <span className={styles.caret} data-open={open ? "" : undefined} aria-hidden="true" />
          <span className={styles.path}>{path}</span>
        </button>
        {props.onComment ? (
          <button
            type="button"
            className={styles.switch}
            aria-label={`Comment on ${path}`}
            onClick={() => {
              props.onComment?.({
                path,
                side: entry.binary ? "file" : entry.status === "D" ? "before" : "after",
                line: "",
              });
            }}
          >
            Comment
          </button>
        ) : null}
        {imageType !== null && !entry.binary ? (
          <button
            type="button"
            className={styles.switch}
            onClick={() => {
              setRendered((shown) => !shown);
            }}
          >
            {rendered ? "Show source" : "Show image"}
          </button>
        ) : null}
        <span className={styles.badge}>
          {STATUS_WORDS[entry.status] ?? entry.status}
          {entry.binary ? ", binary" : ` ${counts(entry.added, entry.removed)}`}
        </span>
      </figcaption>
      {!open ? null : entry.binary && imageType === null ? (
        <p id={bodyId} className={styles.note}>
          This is a binary file; there is no text diff.
        </p>
      ) : (
        <div
          id={bodyId}
          ref={body}
          style={view.near ? undefined : { height: view.height ?? estimate }}
        >
          {!view.near ? null : asImage ? (
            <ImageDiff
              taskId={taskId}
              path={path}
              status={entry.status}
              version={version}
              access={access}
              mode={imageMode ?? "side"}
              onModeChange={onImageMode}
            />
          ) : (
            <FileDiff
              onComment={props.onComment}
              taskId={taskId}
              path={path}
              version={version}
              access={access}
              estimate={estimate}
            />
          )}
        </div>
      )}
    </figure>
  );
});

interface ChangesProps {
  onComment?: CommentOnChange | undefined;
  taskId: string;
  files: DiffFiles;
  access: FileAccess;
}

/** The tree of changed files beside their diffs, stacked in the tree's order. */
function Changes({ taskId, files, access, onComment }: ChangesProps) {
  const filterId = useId();
  const [filter, setFilter] = useState("");
  const [current, setCurrent] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [watcher] = useState(nearWatcher);
  // One comparison for every image of the tab, kept while a section leaves the viewport.
  const [imageMode, setImageMode] = useState(readStoredImageMode);
  const sections = useRef(new Map<string, HTMLElement>());
  // The file chosen in the tree stays the current one while it is on screen, also when the page
  // is too short to bring it to the top; the next scroll by hand releases it.
  const chosen = useRef<string | null>(null);

  const needle = useDeferredValue(filter).trim().toLowerCase();
  const nodes = useMemo(
    () =>
      buildTree(
        needle === ""
          ? files.files
          : files.files.filter((entry) => entry.path.toLowerCase().includes(needle)),
      ),
    [files.files, needle],
  );
  const ordered = useMemo(() => filesOf(nodes), [nodes]);

  const register = useCallback((path: string, element: HTMLElement | null) => {
    if (element === null) sections.current.delete(path);
    else sections.current.set(path, element);
  }, []);

  const toggle = useCallback((path: string) => {
    setCollapsed((before) => {
      const next = new Set(before);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }, []);

  const chooseImageMode = useCallback((mode: ImageMode) => {
    storeImageMode(mode);
    setImageMode(mode);
  }, []);

  const show = useCallback((path: string) => {
    const element = sections.current.get(path);
    if (element === undefined) return;
    chosen.current = path;
    // Not smooth: a glide over hundreds of files would load every one on the way.
    element.scrollIntoView({ block: "start" });
    setCurrent(path);
  }, []);

  // The file being read is the last one whose section starts at or above the top of the page.
  // Sections are in document order, so a binary search finds it with a few measurements a frame.
  // Collapsing a file moves the others without a scroll, so it is read again then.
  useEffect(() => {
    let frame = 0;
    let line = topbarHeight() + 2;
    const topOf = (path: string | undefined) =>
      (path === undefined ? undefined : sections.current.get(path))?.getBoundingClientRect().top;

    function read() {
      frame = 0;
      const held = topOf(chosen.current ?? undefined);
      if (chosen.current !== null && held !== undefined && held >= 0 && held < window.innerHeight) {
        setCurrent(chosen.current);
        return;
      }
      let low = 0;
      let high = ordered.length - 1;
      let found = 0;
      while (low <= high) {
        const middle = (low + high) >> 1;
        if ((topOf(ordered[middle]?.path) ?? Infinity) <= line) {
          found = middle;
          low = middle + 1;
        } else {
          high = middle - 1;
        }
      }
      setCurrent(ordered[found]?.path ?? null);
    }
    function onScroll() {
      if (frame === 0) frame = requestAnimationFrame(read);
    }
    function onResize() {
      line = topbarHeight() + 2;
      onScroll();
    }
    function release() {
      chosen.current = null;
    }

    const inputs = ["wheel", "touchmove", "keydown", "pointerdown"] as const;
    // Capturing: a choice made in the tree by this very key or click is recorded after it.
    const early = { passive: true, capture: true };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    for (const input of inputs) window.addEventListener(input, release, early);
    onScroll();
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      for (const input of inputs) window.removeEventListener(input, release, early);
    };
  }, [ordered, collapsed]);

  const total = files.files.length;
  const added = files.files.reduce((sum, entry) => sum + entry.added, 0);
  const removed = files.files.reduce((sum, entry) => sum + entry.removed, 0);
  return (
    <div className={styles.changes}>
      <p className={styles.quiet}>
        {counts(added, removed)} in {total} {total === 1 ? "file" : "files"}
        {files.mergeBase === null ? null : (
          <>
            {" "}
            against <span className="mono">{files.mergeBase.slice(0, 12)}</span>
          </>
        )}
      </p>
      <div className={styles.columns}>
        <div className={styles.side}>
          <label htmlFor={filterId} className="visually-hidden">
            Filter files by path
          </label>
          <Input
            id={filterId}
            machine
            placeholder="Filter files by path"
            autoComplete="off"
            spellCheck={false}
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
            }}
          />
          {needle === "" ? null : (
            <p className={styles.quiet} role="status">
              {ordered.length} of {total} {total === 1 ? "file" : "files"}
            </p>
          )}
          <FileTree nodes={nodes} current={current} onSelect={show} />
        </div>
        <div className={styles.list}>
          {ordered.length === 0 ? (
            <p className={styles.quiet}>No changed file has “{filter.trim()}” in its path.</p>
          ) : (
            ordered.map((entry) => (
              <FileSection
                key={entry.path}
                onComment={onComment}
                taskId={taskId}
                entry={entry}
                version={files.changeKey}
                access={access}
                open={!collapsed.has(entry.path)}
                watcher={watcher}
                onToggle={toggle}
                register={register}
                imageMode={imageTypeOf(entry.path) === null ? undefined : imageMode}
                onImageMode={chooseImageMode}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The files a task changed: a directory tree, and beside it every file's diff in one scrolling
 * column. Diffs load as they come near the viewport.
 */
export function ChangesTab({ taskId, files, finished, access, onComment }: ChangesTabProps) {
  if (files === undefined) return <p className={styles.quiet}>Loading changes.</p>;
  if (!files.worktree) {
    return (
      <p className={styles.quiet}>
        {finished
          ? "The worktree was removed when the task finished."
          : "This task has no worktree yet. Starting the task creates it."}
      </p>
    );
  }
  if (files.files.length === 0) {
    return <p className={styles.quiet}>No file has changed against the merge base yet.</p>;
  }
  return <Changes taskId={taskId} files={files} access={access} onComment={onComment} />;
}
