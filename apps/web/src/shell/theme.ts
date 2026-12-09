import { THEMES, type Theme } from "@fctry/core";
import { useSyncExternalStore } from "react";

export const THEME_STORAGE_KEY = "fctry.theme";

/**
 * Runs inline in <head> before the first paint: the stored choice, else the system preference.
 * It runs before any module loads, so it spells out the two theme names itself.
 */
export const THEME_HEAD_SCRIPT = `(function(){var d=document.documentElement,t;try{t=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)})}catch(e){}if(t!=="paper"&&t!=="ink"){t=window.matchMedia("(prefers-color-scheme: dark)").matches?"ink":"paper"}d.dataset.theme=t})();`;

function isTheme(value: string | undefined): value is Theme {
  return THEMES.some((theme) => theme === value);
}

/** The theme the head script applied to <html>. */
export function readTheme(): Theme {
  if (typeof document === "undefined") return "paper";
  const value = document.documentElement.dataset.theme;
  return isTheme(value) ? value : "paper";
}

/** Applies a theme and remembers it. */
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage can be unavailable (private mode); the theme still applies for this page.
  }
}

function subscribeTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => {
    observer.disconnect();
  };
}

/** The theme on `<html>`, following every change wherever it comes from. */
export function useTheme(): Theme {
  return useSyncExternalStore(subscribeTheme, readTheme, () => "paper");
}
