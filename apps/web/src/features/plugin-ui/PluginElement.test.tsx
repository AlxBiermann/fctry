import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { el, markdown, onFactoryEvent } from "./host.ts";
import type { PluginFctry } from "./host.ts";
import { PluginElement } from "./PluginElement.tsx";
import { pluginStyles } from "./styles.ts";

const fctry: PluginFctry = {
  rpc: () => Promise.resolve(null),
  navigate: () => undefined,
  theme: "paper",
  styles: new CSSStyleSheet(),
  el,
  markdown,
  on: onFactoryEvent,
  errorText: String,
};

/** An element that records every property the host sets through its class setters. */
function defineProbe(tag: string): void {
  customElements.define(
    tag,
    class extends HTMLElement {
      sets: string[] = [];
      #task: unknown;
      #project: unknown;
      #fctry: unknown;
      set task(value: unknown) {
        this.sets.push("task");
        this.#task = value;
      }
      get task(): unknown {
        return this.#task;
      }
      set project(value: unknown) {
        this.sets.push("project");
        this.#project = value;
      }
      get project(): unknown {
        return this.#project;
      }
      set fctry(value: unknown) {
        this.sets.push("fctry");
        this.#fctry = value;
      }
      get fctry(): unknown {
        return this.#fctry;
      }
    },
  );
}

type Probe = HTMLElement & { sets: string[]; task: unknown; project: unknown; fctry: unknown };

function probe(container: HTMLElement, tag: string): Probe {
  const element = container.querySelector(tag);
  if (element === null) throw new Error(`${tag} is not rendered`);
  return element as Probe;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("PluginElement", () => {
  it("sets task, project and fctry on the element and sets them again on every change", () => {
    defineProbe("fctry-demo-probe");
    const first = { id: "D-1", title: "First" };
    const project = { id: "aletha" };
    const { container, rerender } = render(
      <PluginElement
        plugin="demo"
        tag="fctry-demo-probe"
        task={first}
        project={project}
        fctry={fctry}
      />,
    );
    const element = probe(container, "fctry-demo-probe");
    expect(element.task).toBe(first);
    expect(element.project).toBe(project);
    expect(element.fctry).toBe(fctry);
    expect(element.sets).toEqual(["task", "project", "fctry"]);

    const second = { id: "D-1", title: "Second" };
    const ink = { ...fctry, theme: "ink" as const };
    rerender(
      <PluginElement
        plugin="demo"
        tag="fctry-demo-probe"
        task={second}
        project={project}
        fctry={ink}
      />,
    );
    expect(probe(container, "fctry-demo-probe")).toBe(element);
    expect(element.task).toBe(second);
    expect(element.fctry).toBe(ink);
    expect(element.sets.filter((name) => name === "task")).toHaveLength(2);
  });

  it("initializes each already-defined view when switching plugins in the same project", () => {
    defineProbe("fctry-first-view");
    defineProbe("fctry-second-view");
    const project = { id: "aletha" };
    const first = (
      <PluginElement plugin="first" tag="fctry-first-view" project={project} fctry={fctry} />
    );
    const { container, rerender } = render(first);

    rerender(
      <PluginElement plugin="second" tag="fctry-second-view" project={project} fctry={fctry} />,
    );
    const second = probe(container, "fctry-second-view");
    expect(second.project).toBe(project);
    expect(second.fctry).toBe(fctry);

    rerender(first);
    const restored = probe(container, "fctry-first-view");
    expect(restored.project).toBe(project);
    expect(restored.fctry).toBe(fctry);
  });

  it("waits for a late definition so the properties reach the class setters", async () => {
    const task = { id: "D-2" };
    const { container } = render(
      <PluginElement plugin="demo" tag="fctry-demo-late" task={task} fctry={fctry} />,
    );
    expect(container.querySelector("fctry-demo-late")).toBeNull();
    await act(async () => {
      defineProbe("fctry-demo-late");
      await customElements.whenDefined("fctry-demo-late");
    });
    const element = probe(container, "fctry-demo-late");
    expect(element.sets).toEqual(["task", "fctry"]);
    expect(element.task).toBe(task);
    expect(Object.hasOwn(element, "task")).toBe(false);
  });

  it("renders a tag defined between its first render and the effect", async () => {
    const task = { id: "D-3" };
    // Renders after the host in the same pass, so the tag is defined before the host's effect.
    function DefineDuringRender() {
      if (customElements.get("fctry-demo-race") === undefined) defineProbe("fctry-demo-race");
      return null;
    }
    let container: HTMLElement | undefined;
    await act(async () => {
      container = render(
        <>
          <PluginElement plugin="demo" tag="fctry-demo-race" task={task} fctry={fctry} />
          <DefineDuringRender />
        </>,
      ).container;
      await Promise.resolve();
    });
    if (container === undefined) throw new Error("not rendered");
    expect(probe(container, "fctry-demo-race").task).toBe(task);
  });

  it("shows the fallback sentence when the tag is still undefined after 3 s", () => {
    vi.useFakeTimers();
    render(<PluginElement plugin="demo" tag="fctry-demo-missing" fctry={fctry} />);
    const text = "Plugin demo did not define fctry-demo-missing.";
    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(screen.queryByText(text)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByText(text)).toBeTruthy();
  });
});

describe("pluginStyles", () => {
  it("parses into one shared sheet with every primitive class a plugin may adopt", () => {
    const sheet = pluginStyles();
    expect(pluginStyles()).toBe(sheet);
    const selectors = [...sheet.cssRules].map((rule) => (rule as CSSStyleRule).selectorText);
    for (const name of [
      ".lamp",
      ".verdict",
      ".kv",
      ".panel",
      ".button",
      ".field",
      ".label",
      ".control",
      ".select",
      ".check",
      ".error",
      ".meta",
      ".mono",
      ".md",
    ]) {
      expect(selectors).toContain(name);
    }
  });
});
