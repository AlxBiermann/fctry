import { useState } from "react";
import type { Theme } from "@fctry/core";
import { applyTheme, readTheme } from "./theme.ts";
import styles from "./Sidebar.module.css";

const OPTIONS: readonly { theme: Theme; label: string }[] = [
  { theme: "paper", label: "Paper" },
  { theme: "ink", label: "Ink" },
];

/** Switches between the paper and ink themes and stores the choice in `localStorage`. */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(readTheme);
  return (
    <div role="group" aria-label="Theme" className={styles.theme}>
      {OPTIONS.map((option) => (
        <button
          key={option.theme}
          type="button"
          className={styles.themeOption}
          aria-pressed={theme === option.theme}
          onClick={() => {
            applyTheme(option.theme);
            setTheme(option.theme);
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
