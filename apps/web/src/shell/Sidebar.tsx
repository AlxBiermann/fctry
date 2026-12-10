import { useId, useRef, useState } from "react";
import type { Area } from "@fctry/core";
import { NavIcon, type NavIconName } from "./NavIcon.tsx";
import { NavLink } from "./NavLink.tsx";
import { ProjectSwitcher, type ProjectOption } from "./ProjectSwitcher.tsx";
import { applyRail, useRail } from "./rail.ts";
import { ThemeToggle } from "./ThemeToggle.tsx";
import styles from "./Sidebar.module.css";

const AREA_LINKS: readonly { area: Area; href: string; title: string }[] = [
  { area: "review", href: "/review", title: "Review" },
  { area: "refine", href: "/refine", title: "Refine" },
  { area: "build", href: "/build", title: "Build" },
  { area: "maintain", href: "/maintain", title: "Maintain" },
];

const ADMIN_LINKS: readonly { href: string; title: string; icon: NavIconName }[] = [
  { href: "/stats", title: "Stats", icon: "stats" },
  { href: "/corrections", title: "Corrections", icon: "improve" },
  { href: "/plugins", title: "Plugins", icon: "plugins" },
  { href: "/projects", title: "Projects", icon: "projects" },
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
  /** Views declared by enabled plugins, listed after the admin links and before `Settings`. */
  pluginViews?: readonly PluginViewLink[];
}

/**
 * The fixed navigation column, collapsible to a rail of icons; below 900px a top bar with a
 * `Menu` disclosure.
 */
export function Sidebar({
  projects,
  project,
  onProjectChange,
  counts = {},
  pluginViews = [],
}: SidebarProps) {
  const [open, setOpen] = useState(false);
  const rail = useRail();
  const panelId = useId();
  const menu = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
  };
  // On the rail the labels are hidden, so each link carries its name as a tooltip.
  const tip = (title: string) => (rail ? title : undefined);
  const toggleLabel = rail ? "Expand sidebar" : "Collapse sidebar";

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
          <span className={styles.label}>fctry</span>
        </NavLink>
        <button
          type="button"
          className={styles.railToggle}
          aria-label={toggleLabel}
          title={toggleLabel}
          onClick={() => {
            applyRail(!rail);
          }}
        >
          <NavIcon name="rail" />
        </button>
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
              <NavLink href="/" className={styles.link} title={tip("Home")} onNavigate={close}>
                <NavIcon name="home" />
                <span className={styles.label}>Home</span>
              </NavLink>
            </li>
          </ul>
          <ul role="list" className={styles.group}>
            {AREA_LINKS.map((link) => {
              const count = counts[link.area] ?? 0;
              return (
                <li key={link.area}>
                  <NavLink
                    href={link.href}
                    className={styles.link}
                    title={tip(link.title)}
                    onNavigate={close}
                  >
                    <NavIcon name={link.area} />
                    <span className={styles.label}>{link.title}</span>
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
            {ADMIN_LINKS.map((link) => (
              <li key={link.href}>
                <NavLink
                  href={link.href}
                  className={styles.link}
                  title={tip(link.title)}
                  onNavigate={close}
                >
                  <NavIcon name={link.icon} />
                  <span className={styles.label}>{link.title}</span>
                </NavLink>
              </li>
            ))}
            {pluginViews.map((link) => (
              <li key={link.href}>
                <NavLink
                  href={link.href}
                  className={styles.link}
                  title={tip(link.title)}
                  onNavigate={close}
                >
                  <NavIcon name="view" />
                  <span className={styles.label}>{link.title}</span>
                </NavLink>
              </li>
            ))}
            <li>
              <NavLink
                href="/settings"
                className={styles.link}
                title={tip("Settings")}
                onNavigate={close}
              >
                <NavIcon name="settings" />
                <span className={styles.label}>Settings</span>
              </NavLink>
            </li>
          </ul>
        </nav>
        <ThemeToggle />
      </div>
    </aside>
  );
}
