import { useSyncExternalStore } from "react";

export const RAIL_STORAGE_KEY = "fctry.sidebar";

/** Runs inline in <head> after the theme script: a collapsed sidebar is collapsed at first paint. */
export const RAIL_HEAD_SCRIPT = `(function(){try{if(localStorage.getItem(${JSON.stringify(RAIL_STORAGE_KEY)})==="rail")document.documentElement.dataset.nav="rail"}catch(e){}})();`;

/** Whether the sidebar is collapsed to its icon rail (`data-nav="rail"` on <html>). */
export function readRail(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.nav === "rail";
}

/** Collapses the sidebar to icons or expands it, and remembers the choice. */
export function applyRail(rail: boolean): void {
  if (rail) document.documentElement.dataset.nav = "rail";
  else delete document.documentElement.dataset.nav;
  try {
    localStorage.setItem(RAIL_STORAGE_KEY, rail ? "rail" : "full");
  } catch {
    // Storage can be unavailable (private mode); the choice still holds for this page.
  }
}

function subscribeRail(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-nav"] });
  return () => {
    observer.disconnect();
  };
}

/** Whether the sidebar is collapsed, following every change wherever it comes from. */
export function useRail(): boolean {
  return useSyncExternalStore(subscribeRail, readRail, () => false);
}
