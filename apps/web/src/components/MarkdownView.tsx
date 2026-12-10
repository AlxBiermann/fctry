import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

export type PluggableList = NonNullable<Options["rehypePlugins"]>;

const REMARK: PluggableList = [remarkGfm];
const NO_REHYPE: PluggableList = [];

export interface MarkdownViewProps {
  source: string;
  /** Element overrides passed to react-markdown (`img` for remote image gating). */
  components?: Components | undefined;
  /** Rehype plugins; given only in html mode, which then keeps raw HTML for them. */
  rehype?: PluggableList | undefined;
}

/** The Markdown renderer itself; {@link Markdown} loads it lazily, so the stack is not in the entry chunk. */
export function MarkdownView({ source, components, rehype }: MarkdownViewProps) {
  return (
    <ReactMarkdown
      remarkPlugins={REMARK}
      rehypePlugins={rehype ?? NO_REHYPE}
      skipHtml={rehype === undefined}
      {...(components === undefined ? {} : { components })}
    >
      {source}
    </ReactMarkdown>
  );
}

export default MarkdownView;
