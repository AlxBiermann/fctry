import { eventMatches } from "@fctry/core";
import type {
  CommandInput,
  CommandName,
  EventSubscription,
  FactoryEvent,
  PluginElChild,
  PluginElProps,
  PluginUiHost,
} from "@fctry/core";
import { useRouter } from "@tanstack/react-router";
import { createElement, useMemo, type ReactNode } from "react";
import type { Components } from "react-markdown";
import { FACTORY_EVENT } from "../../lib/events.ts";
import { RpcError, errorText, rpc } from "../../lib/rpc.ts";
import { useTheme } from "../../shell/index.ts";
import { pluginStyles } from "./styles.ts";

/** The `fctry` property the host sets on every plugin element. */
export type PluginFctry = PluginUiHost;

/** Commands a plugin element may not run: approving plugins stays with a human on the Plugins page. */
const REFUSED: Readonly<Record<string, true>> = { "plugin.approve": true };

// Plugin commands (`<pluginId>.<verb>`) are not in the core registry's names; the daemon
// validates every name and input, so the call is passed through untyped.
export function pluginRpc(name: string, input: unknown): Promise<unknown> {
  if (REFUSED[name] === true) {
    return Promise.reject(
      new RpcError(
        "forbidden_actor",
        "A plugin cannot approve plugins. A human approves them on the Plugins page.",
      ),
    );
  }
  return rpc(name as CommandName, input as CommandInput<CommandName>);
}

/**
 * An element with its properties: an element property where the element has one, an attribute
 * otherwise; a null or undefined value is left out, and so are null, undefined and false children.
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: PluginElProps<K> | null,
  ...children: PluginElChild[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null) continue;
    if (key in node) (node as unknown as Record<string, unknown>)[key] = value;
    else node.setAttribute(key, typeof value === "string" ? value : JSON.stringify(value));
  }
  for (const child of children) {
    if (child !== null && child !== undefined && child !== false) node.append(child);
  }
  return node;
}

const SAFE_LINK = /^(https?:|mailto:)/i;

/** Plugin Markdown only displays: safe links open in a new tab, the rest is text, images their alt. */
const COMPONENTS: Components = {
  a: ({ href, children }): ReactNode =>
    href !== undefined && SAFE_LINK.test(href)
      ? createElement("a", { href, target: "_blank", rel: "noreferrer noopener" }, children)
      : children,
  img: ({ alt }): ReactNode => alt ?? null,
};

/**
 * Markdown as a `div.md` through the app's own renderer (CommonMark and GFM): raw HTML is
 * dropped, links other than http, https and mailto are text, images show their alt text.
 */
export async function markdown(text: string): Promise<HTMLDivElement> {
  const [{ MarkdownView }, { createRoot }, { flushSync }] = await Promise.all([
    import("../../components/MarkdownView.tsx"),
    import("react-dom/client"),
    import("react-dom"),
  ]);
  const scratch = document.createElement("div");
  const root = createRoot(scratch);
  flushSync(() => {
    root.render(createElement(MarkdownView, { source: text, components: COMPONENTS }));
  });
  const out = el("div", { className: "md" });
  // Copies, so the nodes stay when React unmounts its own.
  for (const node of scratch.childNodes) out.append(node.cloneNode(true));
  root.unmount();
  return out;
}

/** `fn` for each event of `type` the page's event stream brings; returns the function that stops it. */
export function onFactoryEvent(
  type: EventSubscription,
  fn: (event: FactoryEvent) => void,
): () => void {
  const listener = (message: Event) => {
    const event = (message as CustomEvent<FactoryEvent>).detail;
    if (eventMatches(type, event)) fn(event);
  };
  window.addEventListener(FACTORY_EVENT, listener);
  return () => {
    window.removeEventListener(FACTORY_EVENT, listener);
  };
}

/** The `fctry` object for plugin elements; a new object when the theme changes. */
export function usePluginFctry(): PluginFctry {
  const router = useRouter();
  const theme = useTheme();
  return useMemo(
    () => ({
      rpc: pluginRpc,
      navigate: (path: string) => {
        void router.navigate({ href: path });
      },
      theme,
      styles: pluginStyles(),
      el,
      markdown,
      on: onFactoryEvent,
      errorText,
    }),
    [router, theme],
  );
}
