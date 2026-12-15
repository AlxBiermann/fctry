import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ElementType,
  type ReactNode,
} from "react";
import type { PluginFctry } from "./host.ts";

/** How long a declared tag may stay undefined after the host mounts before the fallback shows. */
export const PLUGIN_DEFINE_TIMEOUT_MS = 3000;

/** The sentence shown in place of an element its plugin did not define in time. */
export function missingElementText(plugin: string, tag: string): string {
  return `Plugin ${plugin} did not define ${tag}.`;
}

export interface PluginElementProps {
  plugin: string;
  /** The custom element tag the manifest declares (`fctry-<plugin>-...`). */
  tag: string;
  /** The `task.get` result, for cards and tabs. */
  task?: unknown;
  /** The selected project (`project.get`), or null for `All projects`; for views. */
  project?: unknown;
  fctry: PluginFctry;
  /** Wraps the fallback sentence; the default is a quiet paragraph. */
  renderFallback?: (text: string) => ReactNode;
  timeoutMs?: number;
}

type DefineState = "waiting" | "defined" | "missing";

function initialState(tag: string): DefineState {
  return customElements.get(tag) === undefined ? "waiting" : "defined";
}

/**
 * Renders a plugin's custom element once it is defined and sets `task`, `project` and `fctry` as
 * properties, again on every change. The element is created only after its definition exists, so
 * the properties reach the class setters instead of shadowing them on an un-upgraded element.
 * When the tag is still undefined after `timeoutMs`, the fallback sentence shows instead.
 */
export function PluginElement({
  plugin,
  tag,
  task,
  project,
  fctry,
  renderFallback,
  timeoutMs = PLUGIN_DEFINE_TIMEOUT_MS,
}: PluginElementProps) {
  const [state, setState] = useState<{ tag: string; value: DefineState }>(() => ({
    tag,
    value: initialState(tag),
  }));
  const current = state.tag === tag ? state.value : initialState(tag);
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      if (live)
        setState((prev) =>
          prev.tag === tag && prev.value === "defined" ? prev : { tag, value: "missing" },
        );
    }, timeoutMs);
    customElements.whenDefined(tag).then(
      () => {
        if (live) setState({ tag, value: "defined" });
      },
      () => {
        // Not a valid custom element name: it can never be defined.
        if (live) setState({ tag, value: "missing" });
      },
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [tag, timeoutMs]);

  // A new tag replaces the DOM node even when both tags are defined and the props are unchanged.
  useLayoutEffect(() => {
    const element = ref.current as (HTMLElement & Record<string, unknown>) | null;
    if (element === null) return;
    if (task !== undefined) element.task = task;
    if (project !== undefined) element.project = project;
    element.fctry = fctry;
  }, [tag, current, task, project, fctry]);

  if (current === "missing") {
    const text = missingElementText(plugin, tag);
    return renderFallback === undefined ? <p className="t-meta">{text}</p> : renderFallback(text);
  }
  if (current === "waiting") return null;
  const Element = tag as ElementType;
  return <Element ref={ref} />;
}
