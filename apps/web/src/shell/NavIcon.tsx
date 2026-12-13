import type { ReactNode } from "react";
import styles from "./Sidebar.module.css";

export type NavIconName =
  | "home"
  | "agents"
  | "review"
  | "refine"
  | "build"
  | "maintain"
  | "stats"
  | "improve"
  | "plugins"
  | "projects"
  | "settings"
  | "view"
  | "rail"
  | "update";

const SOLID = { fill: "currentColor", stroke: "none" } as const;

// Drawn on a 20 unit grid from straight strokes and squares only, like the lamps and stage nodes.
const SHAPES: Readonly<Record<NavIconName, ReactNode>> = {
  home: <path d="M3 9.5 10 3.5l7 6V17H3zM8.5 17v-4.5h3V17" />,
  agents: (
    <>
      <path d="M2.5 3.5h15v13h-15zM6 8l2.5 2L6 12" />
      <rect x="10.5" y="11" width="3.5" height="2" {...SOLID} />
    </>
  ),
  review: (
    <>
      <path d="M2 10 10 4l8 6-8 6z" />
      <rect x="8.5" y="8.5" width="3" height="3" {...SOLID} />
    </>
  ),
  refine: <path d="M3 4h14l-5.5 6.5V16l-3-1.5v-4z" />,
  build: <path d="M3 10.5h14v6H3zM10 10.5v6M6.5 4.5h7v6h-7z" />,
  maintain: (
    <>
      <path d="M10 2.5 16.5 6.25v7.5L10 17.5l-6.5-3.75v-7.5z" />
      <rect x="8" y="8" width="4" height="4" />
    </>
  ),
  stats: (
    <>
      <path d="M3 17h14" />
      <rect x="4" y="10" width="3" height="5" {...SOLID} />
      <rect x="8.5" y="6" width="3" height="9" {...SOLID} />
      <rect x="13" y="3" width="3" height="12" {...SOLID} />
    </>
  ),
  improve: <path d="M3 15l5-5 3 3 6-7M12.5 6H17v4.5" />,
  plugins: <path d="M5 8h10v4l-3 3H8l-3-3zM8 8V3M12 8V3M10 15v3" />,
  projects: <path d="M2.5 4.5H8l2 2h7.5V16h-15z" />,
  settings: (
    <>
      <path d="M3 5h7.5M13.5 5H17M3 10h2.5M8.5 10H17M3 15h8.5M14.5 15H17" />
      <rect x="10.5" y="3.5" width="3" height="3" />
      <rect x="5.5" y="8.5" width="3" height="3" />
      <rect x="11.5" y="13.5" width="3" height="3" />
    </>
  ),
  view: <path d="M3 3.5h14v13H3zM3 7.5h14" />,
  rail: <path d="M2.5 3.5h15v13h-15zM7.5 3.5v13" />,
  update: <path d="M10 14V3.5M5.5 8 10 3.5 14.5 8M3 17h14" />,
};

/** A navigation icon; decorative, the link's text names it. */
export function NavIcon({ name }: { name: NavIconName }) {
  return (
    <svg
      className={styles.icon}
      viewBox="0 0 20 20"
      width={20}
      height={20}
      aria-hidden="true"
      focusable="false"
    >
      {SHAPES[name]}
    </svg>
  );
}
