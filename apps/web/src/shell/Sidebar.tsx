import { useId, useRef, useState } from "react";
import type { Area } from "@fctry/core";
import { withProject } from "../lib/project.ts";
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
  /** The newer fctry release to offer; null or missing shows nothing. */
  update?: string | null;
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
  update = null,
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
  // Every link keeps the selected project.
  const to = (href: string) => withProject(href, project);
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const toggleLabel = rail ? "Expand sidebar" : "Collapse sidebar";

  return (
    <aside
      className={styles.sidebar}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        menu.current?.focus();
      }}
    >
      <div className={styles.bar}>
        <NavLink href={to("/")} className={styles.mark} onNavigate={close} markCurrent={false}>
          <svg
            className={styles.markIcon}
            viewBox="0 0 20 20"
            width={32}
            height={32}
            aria-hidden="true"
            focusable="false"
          >
            <use href="/fctry-mark.svg#mark" />
          </svg>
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
          {/* Below 900px the area counts sit in the closed menu: their total shows beside it. */}
          {total > 0 ? (
            <span className={styles.menuCount}>
              <span className="visually-hidden">, </span>
              {total}
              {total === 1 ? " needs you" : " need you"}
            </span>
          ) : null}
        </button>
      </div>
      <div id={panelId} className={styles.panel} data-open={open ? "" : undefined}>
        <ProjectSwitcher
          projects={projects}
          value={project}
          onChange={(value) => {
            if (open) {
              close();
              menu.current?.focus();
            }
            onProjectChange(value);
          }}
        />
        <nav aria-label="Main" className={styles.nav}>
          <ul role="list" className={styles.group}>
            <li>
              <NavLink
                href={to("/")}
                className={styles.link}
                title={tip("Home")}
                onNavigate={close}
              >
                <NavIcon name="home" />
                <span className={styles.label}>Home</span>
              </NavLink>
            </li>
            <li>
              <NavLink
                href={to("/agents")}
                className={styles.link}
                title={tip("Agents")}
                onNavigate={close}
              >
                <NavIcon name="agents" />
                <span className={styles.label}>Agents</span>
              </NavLink>
            </li>
          </ul>
          <ul role="list" className={styles.group}>
            {AREA_LINKS.map((link) => {
              const count = counts[link.area] ?? 0;
              return (
                <li key={link.area}>
                  <NavLink
                    href={to(link.href)}
                    className={styles.link}
                    title={tip(
                      count > 0
                        ? `${link.title}, ${String(count)} ${count === 1 ? "needs" : "need"} you`
                        : link.title,
                    )}
                    onNavigate={close}
                  >
                    <NavIcon name={link.area} />
                    <span className={styles.label}>{link.title}</span>
                    {count > 0 ? (
                      <span className={styles.count}>
                        <span className="visually-hidden">, </span>
                        {count}
                        <span className={styles.label}>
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
                  href={to(link.href)}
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
                  href={to(link.href)}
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
                href={to("/settings")}
                className={styles.link}
                title={tip("Settings")}
                onNavigate={close}
              >
                <NavIcon name="settings" />
                <span className={styles.label}>Settings</span>
              </NavLink>
            </li>
            {update === null ? null : (
              <li>
                <NavLink
                  href={to("/settings")}
                  className={styles.link}
                  title={tip(`Update to ${update}`)}
                  onNavigate={close}
                  markCurrent={false}
                >
                  <NavIcon name="update" />
                  <span className={styles.label}>Update to {update}</span>
                </NavLink>
              </li>
            )}
          </ul>
        </nav>
        <ThemeToggle />
      </div>
    </aside>
  );
}
