import { useLayoutEffect, useState, type RefObject } from "react";

/** How many children of a sideways scrolling element are cut off on each side of its visible part. */
export interface ScrollEdges {
  before: number;
  after: number;
}

const NONE: ScrollEdges = { before: 0, after: 0 };

function measure(element: HTMLElement): ScrollEdges {
  if (element.scrollWidth <= element.clientWidth) return NONE;
  const box = element.getBoundingClientRect();
  let before = 0;
  let after = 0;
  for (const child of element.children) {
    const rect = child.getBoundingClientRect();
    if (rect.left < box.left - 1) before += 1;
    else if (rect.right > box.right + 1) after += 1;
  }
  return { before, after };
}

/**
 * Counts the children of `ref` that lie partly or wholly outside its visible part, before and
 * after, and keeps the count up to date while it scrolls or changes size. Drives the edge fade
 * that tells a list or board scrolls sideways.
 */
export function useScrollEdges(ref: RefObject<HTMLElement | null>): ScrollEdges {
  const [edges, setEdges] = useState(NONE);

  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    function update() {
      if (element === null) return;
      const next = measure(element);
      setEdges((prev) => (prev.before === next.before && prev.after === next.after ? prev : next));
    }
    update();
    const resizes = new ResizeObserver(update);
    resizes.observe(element);
    for (const child of element.children) resizes.observe(child);
    element.addEventListener("scroll", update, { passive: true });
    return () => {
      resizes.disconnect();
      element.removeEventListener("scroll", update);
    };
  });

  return edges;
}
