import { useEffect, useRef } from "react";

/** `g` then one of these keys goes to the page. */
export const GO_KEYS: Readonly<Record<string, { href: string; title: string }>> = {
  h: { href: "/", title: "Home" },
  r: { href: "/review", title: "Review" },
  f: { href: "/refine", title: "Refine" },
  b: { href: "/build", title: "Build" },
  m: { href: "/maintain", title: "Maintain" },
};

/** How long after `g` the second key still counts, in milliseconds. */
const GO_WINDOW_MS = 1500;

const EDITABLE = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

/**
 * True when the key belongs to what has focus: a form field, editable text, or anything inside a
 * plugin element (a custom element, whose shadow DOM hides its own fields). Reads the composed
 * path, because an event from a shadow root is retargeted to its host.
 */
export function isOwnKeyTarget(event: Event): boolean {
  return event
    .composedPath()
    .some(
      (node) =>
        node instanceof Element &&
        (node.localName.includes("-") ||
          node.matches(EDITABLE) ||
          (node instanceof HTMLElement && node.isContentEditable)),
    );
}

export interface ShortcutHandlers {
  /** `Cmd+K` or `Ctrl+K`. */
  onPalette: () => void;
  /** `?`. */
  onHelp: () => void;
  /** `g` then `h`, `r`, `f`, `b` or `m`, with the page's path. */
  onGo: (href: string) => void;
}

/**
 * The app's keyboard shortcuts on `window`. None fires while focus is in a field, in editable text
 * or inside a plugin element, while a modifier other than the one of `K` is held, or while a dialog
 * is open (it has its own keys).
 */
export function useShortcuts(handlers: ShortcutHandlers): void {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });
  useEffect(() => {
    let goSince: number | null = null;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || isOwnKeyTarget(event)) return;
      if (document.querySelector("dialog[open]") !== null) return;
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && key === "k") {
        event.preventDefault();
        goSince = null;
        latest.current.onPalette();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const now = performance.now();
      if (goSince !== null && now - goSince <= GO_WINDOW_MS) {
        goSince = null;
        const target = GO_KEYS[event.key];
        if (target === undefined) return;
        event.preventDefault();
        latest.current.onGo(target.href);
        return;
      }
      goSince = null;
      if (event.key === "g") {
        goSince = now;
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        latest.current.onHelp();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);
}
