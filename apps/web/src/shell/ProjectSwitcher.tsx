import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import styles from "./Sidebar.module.css";

export interface ProjectOption {
  id: string;
  name: string;
}

export interface ProjectSwitcherProps {
  projects: readonly ProjectOption[];
  /** Selected project id; `null` is `All projects`. */
  value: string | null;
  onChange: (value: string | null) => void;
}

const ALL = { id: null, name: "All projects" };

/** The trigger stays compact on the icon rail; the search always opens at full width. */
export function ProjectSwitcher({ projects, value, onChange }: ProjectSwitcherProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const listId = useId();
  const selected = projects.find((project) => project.id === value) ?? ALL;

  useLayoutEffect(() => {
    const button = trigger.current;
    const popup = menu.current;
    if (!open || !button || !popup) return;
    // A fixed descendant of a sticky sidebar needs explicit viewport coordinates in WebKit.
    const place = () => {
      const { bottom, left } = button.getBoundingClientRect();
      popup.style.top = `${String(bottom)}px`;
      popup.style.left = `${String(left)}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(button);
    return () => {
      observer.disconnect();
    };
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  return (
    <div className={styles.switcher}>
      <button
        ref={trigger}
        type="button"
        className={styles.projectButton}
        title={selected.name}
        data-short={selected.id === null ? "All" : selected.name.slice(0, 2)}
        aria-label={`Project: ${selected.name}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onMouseDown={(event) => {
          // Keep the search from closing on blur before the toggle receives the click.
          if (open) event.preventDefault();
        }}
        onClick={() => {
          if (open) close();
          else setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span>{selected.name}</span>
      </button>
      {open ? (
        <div ref={menu} className={styles.projectMenu}>
          <ProjectSearch
            listId={listId}
            projects={projects}
            value={value}
            onBlur={() => {
              setOpen(false);
            }}
            onCancel={close}
            onChange={(id) => {
              close();
              if (id !== value) onChange(id);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

interface ProjectSearchProps extends ProjectSwitcherProps {
  listId: string;
  onBlur: () => void;
  onCancel: () => void;
}

function ProjectSearch({
  listId,
  projects,
  value,
  onBlur,
  onCancel,
  onChange,
}: ProjectSearchProps) {
  const [query, setQuery] = useState("");
  // A refresh can reorder the projects. Follow the highlighted id, not its old index.
  const [cursor, setCursor] = useState<string | null | undefined>(value);
  const active = useRef<HTMLLIElement>(null);
  const results = useMemo(() => {
    const text = query.trim().toLowerCase();
    if (text === "") return [ALL, ...projects];
    const words = text.split(/\s+/);
    const matches = projects.filter(({ name, id }) => {
      const label = `${name} ${id}`.toLowerCase();
      return words.every((word) => label.includes(word));
    });
    // Typing part of a project name must not put the global scope ahead of a real match.
    return ALL.name.toLowerCase().includes(text) ? [...matches, ALL] : matches;
  }, [projects, query]);
  const index = Math.max(
    0,
    results.findIndex((project) => project.id === cursor),
  );
  const current = results[index];
  const optionId = (id: string | null) => `${listId}-${id ?? ""}`;

  useLayoutEffect(() => {
    active.current?.scrollIntoView({ block: "nearest" });
  }, [index, query]);

  return (
    <>
      <input
        autoFocus
        type="search"
        role="combobox"
        className={styles.projectSearch}
        placeholder="Search by name or ID"
        aria-label="Search projects"
        aria-expanded="true"
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={current && optionId(current.id)}
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(event) => {
          setQuery(event.currentTarget.value);
          setCursor(undefined);
        }}
        onBlur={onBlur}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) {
            event.stopPropagation();
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (current) onChange(current.id);
          } else if (current && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            setCursor(results[(index + step + results.length) % results.length]?.id);
          }
        }}
      />
      <ul
        role="listbox"
        tabIndex={-1}
        aria-label="Projects"
        id={listId}
        className={styles.projectList}
        onMouseDown={(event) => {
          // Pointer selection and scrollbar drags leave keyboard focus in the search.
          event.preventDefault();
        }}
      >
        {results.map((project) => (
          <li
            key={project.id ?? ""}
            id={optionId(project.id)}
            ref={project === current ? active : null}
            role="option"
            aria-selected={project.id === value}
            data-active={project === current ? "" : undefined}
            className={styles.projectOption}
            onMouseMove={() => {
              if (project !== current) setCursor(project.id);
            }}
            onClick={() => {
              onChange(project.id);
            }}
          >
            <span>{project.name}</span>
            {project.id !== null && project.id !== project.name.toLowerCase() ? (
              <code>{project.id}</code>
            ) : null}
          </li>
        ))}
      </ul>
      <p className={styles.noProjects} role="status">
        {current ? "" : "No matching projects."}
      </p>
    </>
  );
}
