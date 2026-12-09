import { useLayoutEffect, useRef, type RefObject } from "react";

interface Placement {
  x: number;
  y: number;
  column: string;
}

const MOVE_MS = 180;

/**
 * FLIP for cards that change column: after each render every `[data-flip-id]` element below
 * `root` that sits in another `data-flip-column` than before slides from its old place in 180 ms.
 * Nothing moves with `prefers-reduced-motion: reduce`. `layoutKey` changes when the board does.
 */
export function useFlip(root: RefObject<HTMLElement | null>, layoutKey: unknown): void {
  const last = useRef(new Map<string, Placement>());

  useLayoutEffect(() => {
    const container = root.current;
    if (container === null) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const next = new Map<string, Placement>();
    for (const element of container.querySelectorAll<HTMLElement>("[data-flip-id]")) {
      const id = element.dataset.flipId ?? "";
      const column = element.dataset.flipColumn ?? "";
      const rect = element.getBoundingClientRect();
      // Positions are kept in the scroll container's coordinates so a horizontal scroll between
      // renders does not count as a move.
      const placement = { x: rect.left + container.scrollLeft, y: rect.top, column };
      next.set(id, placement);
      const previous = last.current.get(id);
      if (reduce || previous === undefined || previous.column === column) continue;
      const dx = previous.x - placement.x;
      const dy = previous.y - placement.y;
      if (dx === 0 && dy === 0) continue;
      element.animate(
        [{ transform: `translate(${String(dx)}px, ${String(dy)}px)` }, { transform: "none" }],
        { duration: MOVE_MS, easing: "ease" },
      );
    }
    last.current = next;
  }, [root, layoutKey]);
}
