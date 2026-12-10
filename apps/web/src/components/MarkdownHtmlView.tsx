import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import { MarkdownView, type MarkdownViewProps, type PluggableList } from "./MarkdownView.tsx";

const REHYPE: PluggableList = [rehypeRaw, rehypeSanitize];

/** The html mode of {@link MarkdownView}: raw HTML parsed, then sanitized. Its own chunk, loaded only when needed. */
export default function MarkdownHtmlView(props: Omit<MarkdownViewProps, "rehype">) {
  return <MarkdownView {...props} rehype={REHYPE} />;
}
