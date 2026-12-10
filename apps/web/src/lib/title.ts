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
