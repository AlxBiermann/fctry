import { lazy, Suspense } from "react";
import type { Components } from "react-markdown";
import styles from "./Markdown.module.css";

const MarkdownView = lazy(() => import("./MarkdownView.tsx"));
const MarkdownHtmlView = lazy(() => import("./MarkdownHtmlView.tsx"));

export interface MarkdownProps {
  source: string;
  /** Keep raw HTML in the source, sanitized (a pull request description from GitHub). */
  html?: boolean;
  /** Element overrides passed to react-markdown, e.g. an `img` that gates remote images. */
  components?: Components;
}

/**
 * Renders Markdown (CommonMark plus GFM tables, task lists and strikethrough) to React elements.
 * Unsafe link protocols are removed. Raw HTML in the source is dropped, unless `html` is set:
 * then it is parsed and sanitized to what GitHub allows in a comment (`details`, lists, images;
 * no scripts, event handlers or styles), which a pull request description from GitHub needs.
 * The Markdown stack loads on first use, the HTML parser only in html mode.
 */
export function Markdown({ source, html = false, components }: MarkdownProps) {
  const View = html ? MarkdownHtmlView : MarkdownView;
  return (
    <div className={styles.md}>
      <Suspense fallback={<p className="t-meta">Loading.</p>}>
        <View source={source} components={components} />
      </Suspense>
    </div>
  );
}
