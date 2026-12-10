import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { useScrollEdges } from "./useScrollEdges.ts";
import styles from "./Tabs.module.css";

export interface TabItem {
  id: string;
  label: string;
}

export interface TabsProps {
  tabs: readonly TabItem[];
  /** Id of the selected tab. */
  value: string;
  onChange: (id: string) => void;
  /** Accessible name of the tab list. */
  label: string;
  /** Content of the selected tab's panel. */
  children: ReactNode;
}

/**
 * WAI-ARIA tabs with automatic activation: arrow keys move and select, Home and End jump to the
 * first and last tab, and only the selected tab is in the tab order. A tab keeps its width when it
 * turns bold, and an edge fades while more tabs lie outside the scrolling list.
 */
export function Tabs({ tabs, value, onChange, label, children }: TabsProps) {
  const base = useId();
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const tabId = (id: string) => `${base}-tab-${id}`;
  const panelId = `${base}-panel`;
  const list = useRef<HTMLDivElement>(null);
  const edges = useScrollEdges(list);

  function select(index: number) {
    const tab = tabs[(index + tabs.length) % tabs.length];
    if (tab === undefined) return;
    onChange(tab.id);
    buttons.current.get(tab.id)?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const targets: Readonly<Partial<Record<string, number>>> = {
      ArrowRight: index + 1,
      ArrowLeft: index - 1,
      Home: 0,
      End: tabs.length - 1,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    select(target);
  }

  return (
    <div className={styles.tabs}>
      <div
        className={styles.bar}
        data-more-before={edges.before > 0 ? "" : undefined}
        data-more-after={edges.after > 0 ? "" : undefined}
      >
        <div ref={list} role="tablist" aria-label={label} className={styles.list}>
          {tabs.map((tab, index) => {
            const selected = tab.id === value;
            return (
              <button
                key={tab.id}
                ref={(element) => {
                  if (element === null) buttons.current.delete(tab.id);
                  else buttons.current.set(tab.id, element);
                }}
                type="button"
                role="tab"
                id={tabId(tab.id)}
                className={styles.tab}
                aria-selected={selected}
                aria-controls={selected ? panelId : undefined}
                tabIndex={selected ? 0 : -1}
                onClick={() => {
                  onChange(tab.id);
                }}
                onKeyDown={(event) => {
                  onKeyDown(event, index);
                }}
              >
                <span className={styles.label} data-label={tab.label}>
                  {tab.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div
        role="tabpanel"
        id={panelId}
        aria-labelledby={tabId(value)}
        tabIndex={0}
        className={styles.panel}
      >
        {children}
      </div>
    </div>
  );
}
