import { useId, useRef, useState } from "react";
import type { Area } from "@fctry/core";
import { NavLink } from "./NavLink.tsx";
import { ProjectSwitcher, type ProjectOption } from "./ProjectSwitcher.tsx";
import { ThemeToggle } from "./ThemeToggle.tsx";
import styles from "./Sidebar.module.css";

const AREA_LINKS: readonly { area: Area; href: string; title: string }[] = [
  { area: "review", href: "/review", title: "Review" },
  { area: "refine", href: "/refine", title: "Refine" },
  { area: "build", href: "/build", title: "Build" },
  { area: "maintain", href: "/maintain", title: "Maintain" },
];

const ADMIN_LINKS: readonly { href: string; title: string }[] = [
  { href: "/stats", title: "Stats" },
  { href: "/improve", title: "Improve" },
  { href: "/plugins", title: "Plugins" },
  { href: "/projects", title: "Projects" },
  { href: "/settings", title: "Settings" },
];

export interface PluginViewLink {
  href: string;
  title: string;
}

export interface SidebarProps {
  projects: readonly ProjectOption[];
  /** Selected project id; `null` is `All projects`. */
  project: string | null;
  onProjectChange: (value: string | null) => void;
  /** Per area, how many of its tasks need the human. Zero or missing shows no number. */
  counts?: Partial<Record<Area, number>>;
  /** Views declared by enabled plugins, listed after `Settings`. */
  pluginViews?: readonly PluginViewLink[];
}

/** The fixed navigation column; below 900px a top bar with a `Menu` disclosure. */
export function Sidebar({
  projects,
  project,
  onProjectChange,
  counts = {},
  pluginViews = [],
}: SidebarProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const menu = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
  };

  return (
    <aside
      className={styles.sidebar}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        setOpen(false);
        menu.current?.focus();
      }}
    >
      <div className={styles.bar}>
        <NavLink href="/" className={styles.mark} onNavigate={close} markCurrent={false}>
          <img className={styles.markIcon} src="/fctry-mark.png" alt="" width={32} height={32} />
          fctry
        </NavLink>
        <button
          type="button"
          ref={menu}
          className={styles.menu}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => {
            setOpen(!open);
          }}
        >
          Menu
        </button>
      </div>
      <div id={panelId} className={styles.panel} data-open={open ? "" : undefined}>
        <ProjectSwitcher projects={projects} value={project} onChange={onProjectChange} />
        <nav aria-label="Main" className={styles.nav}>
          <ul role="list" className={styles.group}>
            <li>
              <NavLink href="/" className={styles.link} onNavigate={close}>
                Home
              </NavLink>
            </li>
          </ul>
          <ul role="list" className={styles.group}>
            {AREA_LINKS.map((link) => {
              const count = counts[link.area] ?? 0;
              return (
                <li key={link.area}>
                  <NavLink href={link.href} className={styles.link} onNavigate={close}>
                    {link.title}
                    {count > 0 ? (
                      <span className={styles.count}>
                        <span className="visually-hidden">, </span>
                        {count}
                        <span className="visually-hidden">
                          {count === 1 ? " needs you" : " need you"}
                        </span>
                      </span>
                    ) : null}
                  </NavLink>
                </li>
              );
            })}
          </ul>
          <ul role="list" className={styles.group}>
            {[...ADMIN_LINKS, ...pluginViews].map((link) => (
              <li key={link.href}>
                <NavLink href={link.href} className={styles.link} onNavigate={close}>
                  {link.title}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <ThemeToggle />
      </div>
    </aside>
  );
}
