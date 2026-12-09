import { useLayoutEffect, type RefObject } from "react";

/**
 * Publishes the page offset of `root` as `--board-top`; its CSS caps the height to the viewport
 * below that, so a board that scrolls sideways shows its horizontal scrollbar on the first screen.
 */
export function useFitViewport(root: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = root.current;
    if (element === null) return;
    const fit = () => {
      const top = element.getBoundingClientRect().top + window.scrollY;
      element.style.setProperty("--board-top", `${String(Math.round(top))}px`);
    };
    fit();
    // Content above the board (the `Needs you` rail, wrapping text) moves its top.
    const observer = new ResizeObserver(fit);
    observer.observe(document.body);
    window.addEventListener("resize", fit);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [root]);
}
