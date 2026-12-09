import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import styles from "./Markdown.module.css";

/**
 * Renders Markdown (CommonMark plus GFM tables, task lists and strikethrough) to React elements.
 * Raw HTML in the source is dropped and unsafe link protocols are removed, so ticket bodies from
 * any source render safely.
 */
export function Markdown({ source }: { source: string }) {
  return (
    <div className={styles.md}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>
        {source}
      </ReactMarkdown>
    </div>
  );
}
