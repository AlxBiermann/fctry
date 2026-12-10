import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { TextButton, cx } from "../../components/index.ts";
import { filterItems, type PaletteItem } from "./items.ts";
import styles from "./CommandPalette.module.css";

export interface CommandPaletteProps {
  items: readonly PaletteItem[];
  /** The task list is still loading: the rows show pages only for now. */
  loading?: boolean;
  /** Goes to the chosen page or task; the palette closes first. */
  onSelect: (href: string) => void;
  onClose: () => void;
}

const FOCUSABLE = "input, button, [href], [tabindex]:not([tabindex='-1'])";

/**
 * `Go to`: a modal dialog with one search field over every page and task. Arrow keys move through
 * the results, `Enter` goes, `Esc` and `Close` leave, and focus returns to where it was. Tab stays
 * inside the dialog. Mount it to open it.
 */
export function CommandPalette({ items, loading = false, onSelect, onClose }: CommandPaletteProps) {
  const ref = useRef<HTMLDialogElement>(null);
  // Read while rendering the first time: the field takes focus before any effect runs.
  const [before] = useState(() => document.activeElement);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const titleId = useId();
  const listId = useId();
  const results = filterItems(items, query);
  const current = Math.min(active, results.length - 1);
  const optionId = (index: number) => `${listId}-${String(index)}`;

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, [before]);

  useEffect(() => {
    if (current < 0) return;
    document.getElementById(optionId(current))?.scrollIntoView({ block: "nearest" });
  });

  function go(item: PaletteItem | undefined) {
    if (item === undefined) return;
    onClose();
    onSelect(item.href);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === "Tab") {
      // Keep Tab inside the dialog: wrap from the last control to the first and back.
      const controls = [...(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      const first = controls[0];
      const last = controls.at(-1);
      if (first === undefined || last === undefined) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className={styles.body}>
        <h2 id={titleId} className={styles.title}>
          Go to
        </h2>
        <input
          className={styles.input}
          type="text"
          role="combobox"
          aria-label="Task id, title or page"
          aria-expanded={results.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={current < 0 ? undefined : optionId(current)}
          placeholder="Task id, title or page"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setActive((current + step + results.length) % Math.max(1, results.length));
            } else if (event.key === "Enter") {
              event.preventDefault();
              go(results[current]);
            }
          }}
        />
        <ul id={listId} role="listbox" aria-label="Results" className={styles.list}>
          {results.map((item, index) => (
            <li
              key={item.key}
              id={optionId(index)}
              role="option"
              aria-selected={index === current}
              className={cx(styles.option, index === current && styles.active)}
              onMouseMove={() => {
                if (index !== current) setActive(index);
              }}
              onClick={() => {
                go(item);
              }}
            >
              {item.id === undefined ? null : <span className="mono">{item.id}</span>}
              <span className={styles.label}>{item.label}</span>
              <span className={styles.meta}>{item.meta}</span>
            </li>
          ))}
        </ul>
        <p className={styles.status} role="status">
          {loading
            ? "Loading the tasks."
            : results.length === 0
              ? "Nothing matches. Search by task id, title or page."
              : ""}
        </p>
        <div className={styles.buttons}>
          <TextButton onClick={onClose}>Close</TextButton>
        </div>
      </div>
    </dialog>
  );
}
