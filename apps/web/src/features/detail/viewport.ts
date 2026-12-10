/** How far beyond the viewport a file's diff is already loaded and drawn. */
const NEAR_PX = 1200;

/** A section has to stay near for this long before it loads: a fast scroll past loads nothing. */
const SETTLE_MS = 80;

export interface NearWatcher {
  /** Reports whether `element` is near the viewport; returns the function that stops watching. */
  watch: (element: Element, onChange: (near: boolean) => void) => () => void;
}

/**
 * One IntersectionObserver for every file section of the Changes tab. Without the observer (an
 * old browser) every section counts as near.
 */
export function nearWatcher(): NearWatcher {
  const listeners = new Map<Element, (near: boolean) => void>();
  const settling = new Map<Element, number>();
  /** The elements told they are near; only these are told when they no longer are. */
  const near = new Set<Element>();
  let observer: IntersectionObserver | null = null;

  function forget(element: Element) {
    window.clearTimeout(settling.get(element));
    settling.delete(element);
  }

  function onEntries(entries: IntersectionObserverEntry[]) {
    for (const entry of entries) {
      const element = entry.target;
      forget(element);
      const notify = listeners.get(element);
      if (notify === undefined) continue;
      if (!entry.isIntersecting) {
        if (near.delete(element)) notify(false);
        continue;
      }
      if (near.has(element)) continue;
      settling.set(
        element,
        window.setTimeout(() => {
          settling.delete(element);
          near.add(element);
          notify(true);
        }, SETTLE_MS),
      );
    }
  }

  return {
    watch(element, onChange) {
      if (typeof IntersectionObserver === "undefined") {
        onChange(true);
        return () => undefined;
      }
      observer ??= new IntersectionObserver(onEntries, { rootMargin: `${String(NEAR_PX)}px 0px` });
      listeners.set(element, onChange);
      observer.observe(element);
      return () => {
        forget(element);
        near.delete(element);
        listeners.delete(element);
        observer?.unobserve(element);
        if (listeners.size === 0) {
          observer?.disconnect();
          observer = null;
        }
      };
    },
  };
}

const ANCHORS = typeof CSS !== "undefined" && CSS.supports("overflow-anchor", "auto");
const heights = new WeakMap<Element, number>();
let resizes: ResizeObserver | null = null;

function onResizes(entries: ResizeObserverEntry[]) {
  for (const { target } of entries) {
    const before = heights.get(target);
    const { top, height } = target.getBoundingClientRect();
    heights.set(target, height);
    // Only a section that ended above the viewport moves what is being read.
    if (before !== undefined && before !== height && top + before <= 0) {
      window.scrollBy(0, height - before);
    }
  }
}

/**
 * Keeps the text being read in place when a section above it changes height (its diff loaded).
 * Browsers with scroll anchoring do this themselves; for the others the page is scrolled by the
 * same amount. Returns the function that stops it.
 */
export function holdScroll(element: Element): () => void {
  if (ANCHORS || typeof ResizeObserver === "undefined") return () => undefined;
  resizes ??= new ResizeObserver(onResizes);
  resizes.observe(element);
  return () => {
    resizes?.unobserve(element);
    heights.delete(element);
  };
}

/** Height in px of the bar the sidebar becomes on a narrow screen (`--topbar`); 0 beside it. */
export function topbarHeight(): number {
  const root = getComputedStyle(document.documentElement);
  const rems = Number.parseFloat(root.getPropertyValue("--topbar"));
  return Number.isFinite(rems) ? rems * Number.parseFloat(root.fontSize) : 0;
}
