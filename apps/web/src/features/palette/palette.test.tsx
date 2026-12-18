import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "./CommandPalette.tsx";
import { filterItems, pagesOf, paletteItems, type PaletteTask } from "./items.ts";
import { Palette } from "./Palette.tsx";
import { useShortcuts, type ShortcutHandlers } from "./shortcuts.ts";

afterEach(cleanup);

const TASKS: PaletteTask[] = [
  { id: "B-1", title: "Retry on timeout", kind: "build", project_id: "aletha", status: "done" },
  { id: "F-2", title: "Stats window", kind: "refine", project_id: "aletha", status: "active" },
  { id: "B-12", title: "Board columns", kind: "build", project_id: "fctry", status: "cancelled" },
  { id: "D-3", title: "Docs upkeep", kind: "docs", project_id: "fctry", status: "needs_human" },
];

const ITEMS = paletteItems({
  pages: pagesOf([{ href: "/views/knowledge/entries", title: "Knowledge" }]),
  tasks: TASKS,
  projectNames: { aletha: "aletha", fctry: "fctry" },
  project: null,
});

describe("palette items", () => {
  it("lists every page, then every task newest first, done and cancelled ones too", () => {
    expect(ITEMS.map((item) => item.id ?? item.label)).toEqual([
      "Home",
      "Agents",
      "Review",
      "Refine",
      "Build",
      "Maintain",
      "Stats",
      "Corrections",
      "Plugins",
      "Projects",
      "Knowledge",
      "Settings",
      "Agent settings",
      "Notifications",
      "Plugin settings",
      "D-3",
      "B-12",
      "F-2",
      "B-1",
    ]);
    const tasks = ITEMS.filter((item) => item.id !== undefined);
    expect(tasks.map((item) => item.href)).toEqual([
      "/build/D-3",
      "/build/B-12",
      "/refine/F-2",
      "/build/B-1",
    ]);
    expect(ITEMS.find((item) => item.label === "Notifications")?.href).toBe(
      "/settings/notifications",
    );
    expect(tasks.map((item) => item.meta)).toEqual([
      "fctry, needs you",
      "fctry, cancelled",
      "aletha, active",
      "aletha, done",
    ]);
  });

  it("keeps the selected project on every link", () => {
    const items = paletteItems({
      pages: pagesOf([]),
      tasks: TASKS.slice(0, 1),
      projectNames: {},
      project: "aletha",
    });
    expect(items[0]?.href).toBe("/?project=aletha");
    expect(items.at(-1)?.href).toBe("/build/B-1?project=aletha");
  });

  it("keeps Enter on the task and offers its exact live run right below it across projects", () => {
    const task = {
      id: "B-7",
      title: "Retry requests",
      project_id: "demo",
      kind: "build",
      status: "active",
      agent: {
        label: "Worker",
        harness: "acp",
        runId: "run/7",
        run: { role: "worker", runtime: "acp", approval: true },
      },
    } as const;
    const items = paletteItems({
      pages: [],
      tasks: [task, { ...task, id: "B-8", agent: { ...task.agent, runId: undefined } }],
      projectNames: {},
      project: "other",
    });
    const onSelect = vi.fn();
    render(<CommandPalette items={items} onSelect={onSelect} onClose={vi.fn()} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "B-8" } });
    expect(screen.queryByRole("option", { name: /in Agents/ })).toBeNull();
    fireEvent.change(input, { target: { value: "B-7" } });
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("Retry requests");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("option", { selected: true }).textContent).toContain(
      "Answer in Agents",
    );
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("/agents?run=run%2F7&project=demo");
  });

  it("ranks an exact id first, then ids and titles that start with the query", () => {
    expect(filterItems(ITEMS, "b-1").map((item) => item.id)).toEqual(["B-1", "B-12"]);
    expect(filterItems(ITEMS, " B-12 ").map((item) => item.id)).toEqual(["B-12"]);
    expect(filterItems(ITEMS, "re").map((item) => item.label)).toEqual([
      "Review",
      "Refine",
      "Retry on timeout",
      "Corrections",
    ]);
    expect(filterItems(ITEMS, "columns board").map((item) => item.id)).toEqual(["B-12"]);
    expect(filterItems(ITEMS, "nothing like this")).toEqual([]);
    expect(filterItems(ITEMS, "", 3)).toHaveLength(3);
  });
});

describe("CommandPalette", () => {
  it("is a modal dialog: filters as you type, moves with the arrows and goes with Enter", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(<CommandPalette items={ITEMS} onSelect={onSelect} onClose={onClose} />);
    const dialog = screen.getByRole("dialog", { name: "Go to" });
    const input = within(dialog).getByRole("combobox", { name: "Task id, title or page" });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "b-1" } });
    const options = within(dialog).getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "B-1Retry on timeoutaletha, done",
      "B-12Board columnsfctry, cancelled",
    ]);
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1]?.id);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0]?.id);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSelect).toHaveBeenCalledWith("/build/B-12");
  });

  function liveResults() {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const view = (running: boolean) => {
      const tasks = TASKS.map((task) =>
        running && task.id === "B-1"
          ? {
              ...task,
              status: "active" as const,
              agent: { label: "Worker", harness: "acp", runId: "run-1" },
            }
          : task,
      );
      const items = paletteItems({ pages: pagesOf([]), tasks, projectNames: {}, project: null });
      return <CommandPalette items={items} onSelect={onSelect} onClose={onClose} />;
    };
    const { rerender } = render(view(false));
    const input = screen.getByRole("combobox");
    const search = (value: string) => fireEvent.change(input, { target: { value } });
    const key = (key: string) => fireEvent.keyDown(input, { key });
    function update(running: boolean) {
      rerender(view(running));
    }
    return { onSelect, search, key, update };
  }

  it("keeps the selected task when a run appears above it", () => {
    const { search, key, update, onSelect } = liveResults();
    search("b-1");
    key("ArrowDown");
    update(true);
    key("Enter");
    expect(onSelect).toHaveBeenCalledWith("/build/B-12");
  });

  it("falls back to the same task when the selected run ends, not the next prefix match", () => {
    const { search, key, update, onSelect } = liveResults();
    update(true);
    search("b-1");
    key("ArrowDown");
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("Open in Agents");
    update(false);
    expect(screen.getByRole("option", { selected: true }).textContent).toContain(
      "Retry on timeout",
    );
    key("Enter");
    expect(onSelect).toHaveBeenCalledWith("/build/B-1");
  });

  it("waits for a new selection when the run ends and its task does not match", () => {
    const { search, key, update, onSelect } = liveResults();
    update(true);
    search("agents");
    key("ArrowUp");
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("Open in Agents");
    update(false);
    key("Enter");
    expect(onSelect).not.toHaveBeenCalled();
    key("ArrowDown");
    key("Enter");
    expect(onSelect).toHaveBeenCalledWith("/agents");
  });

  it("says when nothing matches", () => {
    render(<CommandPalette items={ITEMS} onSelect={() => undefined} onClose={() => undefined} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "zzz" } });
    expect(screen.getByRole("status").textContent).toBe(
      "Nothing matches. Search by task id, title or page.",
    );
  });

  it("closes with Escape, keeps Tab inside and gives focus back", () => {
    const trigger = document.createElement("button");
    document.body.append(trigger);
    trigger.focus();
    const onClose = vi.fn();
    const { unmount } = render(
      <CommandPalette items={ITEMS} onSelect={() => undefined} onClose={onClose} />,
    );
    const input = screen.getByRole("combobox");
    const close = screen.getByRole("button", { name: "Close" });
    close.focus();
    fireEvent.keyDown(close, { key: "Tab" });
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
    unmount();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });
});

function Keys(props: ShortcutHandlers) {
  useShortcuts(props);
  return null;
}

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, composed: true, ...init }),
  );
}

describe("useShortcuts", () => {
  function setup() {
    const handlers = { onPalette: vi.fn(), onHelp: vi.fn(), onGo: vi.fn() };
    render(<Keys {...handlers} />);
    return handlers;
  }

  it("opens the palette with Cmd+K or Ctrl+K, lists the shortcuts with ?, goes with g then a key", () => {
    const handlers = setup();
    press(document.body, "k", { metaKey: true });
    press(document.body, "k", { ctrlKey: true });
    expect(handlers.onPalette).toHaveBeenCalledTimes(2);
    press(document.body, "?");
    expect(handlers.onHelp).toHaveBeenCalledOnce();
    for (const [key, href] of [
      ["h", "/"],
      ["r", "/review"],
      ["f", "/refine"],
      ["b", "/build"],
      ["m", "/maintain"],
    ] as const) {
      press(document.body, "g");
      press(document.body, key);
      expect(handlers.onGo).toHaveBeenLastCalledWith(href);
    }
    // A letter without `g` before it does nothing.
    press(document.body, "b");
    expect(handlers.onGo).toHaveBeenCalledTimes(5);
  });

  it("never fires from a field, editable text or inside a plugin element's shadow DOM", () => {
    const handlers = setup();
    const field = document.createElement("textarea");
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    const host = document.createElement("fctry-knowledge-view");
    const shadowInput = document.createElement("input");
    host.attachShadow({ mode: "open" }).append(shadowInput);
    const select = document.createElement("select");
    document.body.append(field, editable, host, select);
    for (const target of [field, editable, shadowInput, select]) {
      press(target, "k", { ctrlKey: true });
      press(target, "?");
      press(target, "g");
      press(target, "b");
    }
    expect(handlers.onPalette).not.toHaveBeenCalled();
    expect(handlers.onHelp).not.toHaveBeenCalled();
    expect(handlers.onGo).not.toHaveBeenCalled();
    for (const node of [field, editable, host, select]) node.remove();
  });
});

describe("Palette", () => {
  function renderPalette(navigate = vi.fn()) {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    client.setQueryData(["task.list", {}], TASKS);
    render(
      <QueryClientProvider client={client}>
        <Palette
          project="aletha"
          projects={[{ id: "aletha", name: "aletha" }]}
          pluginViews={[]}
          navigate={navigate}
        />
      </QueryClientProvider>,
    );
    return navigate;
  }

  it("goes to a task found by its title, keeping the project", () => {
    const navigate = renderPalette();
    act(() => {
      press(document.body, "k", { ctrlKey: true });
    });
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "stats win" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(navigate).toHaveBeenCalledWith("/refine/F-2?project=aletha");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lists the shortcuts with ? and goes to a board with g b", () => {
    const navigate = renderPalette();
    act(() => {
      press(document.body, "g");
      press(document.body, "b");
    });
    expect(navigate).toHaveBeenCalledWith("/build?project=aletha");
    act(() => {
      press(document.body, "?");
    });
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(dialog).getByText("Go to a task or page")).toBeTruthy();
    expect(within(dialog).getByText("g b")).toBeTruthy();
  });
});
