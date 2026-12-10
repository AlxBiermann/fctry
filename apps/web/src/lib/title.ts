import { useEffect } from "react";

/** The document title of a view: `<view> – fctry`. */
export function pageTitle(view: string): string {
  return `${view} – fctry`;
}

/** Route `head` giving the view a fixed document title. */
export function titleHead(view: string) {
  return () => ({ meta: [{ title: pageTitle(view) }] });
}

/**
 * Sets the document title from data a component reads through TanStack Query, which a route's
 * `head` does not see; again whenever `view` changes. Undefined leaves the title of `head`.
 */
export function useDocumentTitle(view: string | undefined): void {
  useEffect(() => {
    if (view !== undefined) document.title = pageTitle(view);
  }, [view]);
}

const BADGE = /^\(\d+\) /;

/** A title with the count of `Needs you` rows in front: `(3) Build – fctry`; none at zero. */
export function badgedTitle(title: string, count: number): string {
  const bare = title.replace(BADGE, "");
  return count > 0 ? `(${String(count)}) ${bare}` : bare;
}

/**
 * Keeps `count` in front of the document title on every page. Routes keep setting bare titles
 * through {@link titleHead} and {@link useDocumentTitle}; each change of the title is badged again
 * before the browser paints, so no route knows about the count.
 */
export function useTitleBadge(count: number): void {
  useEffect(() => {
    function apply(): void {
      const next = badgedTitle(document.title, count);
      if (document.title !== next) document.title = next;
    }
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => {
      observer.disconnect();
      document.title = badgedTitle(document.title, 0);
    };
  }, [count]);
}
