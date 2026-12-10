import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Modal } from "../../lib/Modal.tsx";
import { withProject } from "../../lib/project.ts";
import { rpcQuery } from "../../lib/rpc.ts";
import { CommandPalette } from "./CommandPalette.tsx";
import { pagesOf, paletteItems, type PalettePage } from "./items.ts";
import { GO_KEYS, useShortcuts } from "./shortcuts.ts";
import styles from "./Palette.module.css";

/** The shortcuts as the `?` dialog lists them. */
export const SHORTCUTS: readonly { keys: readonly string[]; what: string }[] = [
  { keys: ["Cmd K", "Ctrl K"], what: "Go to a task or page" },
  ...Object.entries(GO_KEYS).map(([key, target]) => ({
    keys: [`g ${key}`],
    what: `Go to ${target.title}`,
  })),
  { keys: ["/"], what: "Filter the cards of a board" },
  { keys: ["?"], what: "Show the shortcuts" },
];

export interface PaletteProps {
  /** The selected project, kept on every link; null is `All projects`. */
  project: string | null;
  projects: readonly { id: string; name: string }[];
  /** The views of the enabled plugins, as the sidebar lists them. */
  pluginViews: readonly PalettePage[];
  /** Client-side navigation to an app path. */
  navigate: (href: string) => void;
}

/**
 * The keyboard layer of the app: `Cmd/Ctrl+K` opens `Go to` over every page and task (done and
 * cancelled ones too), `g` then a letter goes to Home or an area, `?` lists the shortcuts.
 */
export function Palette({ project, projects, pluginViews, navigate }: PaletteProps) {
  const [open, setOpen] = useState<"palette" | "help" | null>(null);
  const tasks = useQuery({ ...rpcQuery("task.list", {}), enabled: open === "palette" });
  useShortcuts({
    onPalette: () => {
      setOpen("palette");
    },
    onHelp: () => {
      setOpen("help");
    },
    onGo: (href) => {
      navigate(withProject(href, project));
    },
  });

  if (open === "help") {
    return (
      <Modal
        title="Keyboard shortcuts"
        sentence="They work while focus is not in a field."
        onClose={() => {
          setOpen(null);
        }}
      >
        <dl className={styles.keys}>
          {SHORTCUTS.map((shortcut) => (
            <div key={shortcut.what} className={styles.key}>
              <dt>
                {shortcut.keys.map((keys, index) => (
                  <span key={keys}>
                    {index === 0 ? null : " or "}
                    <kbd className="mono">{keys}</kbd>
                  </span>
                ))}
              </dt>
              <dd>{shortcut.what}</dd>
            </div>
          ))}
        </dl>
      </Modal>
    );
  }
  if (open !== "palette") return null;
  const items = paletteItems({
    pages: pagesOf(pluginViews),
    tasks: tasks.data ?? [],
    projectNames: Object.fromEntries(projects.map((entry) => [entry.id, entry.name])),
    project,
  });
  return (
    <CommandPalette
      items={items}
      loading={tasks.isPending}
      onSelect={navigate}
      onClose={() => {
        setOpen(null);
      }}
    />
  );
}
