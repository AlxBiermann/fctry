import ReactMarkdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import styles from "./Markdown.module.css";

/**
 * Renders Markdown (CommonMark plus GFM tables, task lists and strikethrough) to React elements.
 * Unsafe link protocols are removed. Raw HTML in the source is dropped, unless `html` is set:
 * then it is parsed and sanitized to what GitHub allows in a comment (`details`, lists, images;
 * no scripts, event handlers or styles), which a pull request description from GitHub needs.
 */
export function Markdown({ source, html = false }: { source: string; html?: boolean }) {
  return (
    <div className={styles.md}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={html ? [rehypeRaw, rehypeSanitize] : []}
        skipHtml={!html}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
