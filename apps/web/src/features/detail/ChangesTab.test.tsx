import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangesTab } from "./ChangesTab.tsx";
import type { DiffFiles, FileAccess } from "./types.ts";

const FILES: DiffFiles = {
  worktree: true,
  mergeBase: "8d2c4b6a0e1f3a5c7e9b1d3f5a7c9e1b3d5f7a9c",
  changeKey: "key-1",
  files: [
    { path: "src/retry.ts", status: "M", added: 1, removed: 1, binary: false },
    { path: "README.md", status: "M", added: 1, removed: 0, binary: false },
    { path: "src/ui/Banner.tsx", status: "A", added: 1, removed: 0, binary: false },
    { path: "docs/banner.png", status: "?", added: 0, removed: 0, binary: true },
  ],
};

/** The observer of the page under test: `near` tells it which sections are at the viewport. */
let observed: IntersectionObserverCallback;

class FakeIntersectionObserver {
  constructor(callback: IntersectionObserverCallback) {
    observed = callback;
  }
  observe() {
    return undefined;
  }
  unobserve() {
    return undefined;
  }
  disconnect() {
    return undefined;
  }
}

function section(path: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`figure[data-path="${path}"]`);
  if (element === null) throw new Error(`no section of ${path}`);
  return element;
}

function near(paths: string[], isIntersecting = true) {
  act(() => {
    observed(
      paths.map((path): IntersectionObserverEntry => {
        const entry: Partial<IntersectionObserverEntry> = { target: section(path), isIntersecting };
        return entry as IntersectionObserverEntry;
      }),
      {} as IntersectionObserver,
    );
  });
}

function renderChanges() {
  const loadDiff = vi.fn<FileAccess["loadDiff"]>((_taskId, path) =>
    Promise.resolve({ path, diff: `@@ -1 +1 @@\n+line of ${path}\n`, lines: 2 }),
  );
  const access: FileAccess = {
    artifactUrl: () => "",
    loadTranscript: () => Promise.resolve(""),
    loadDiff,
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChangesTab taskId="B-14" files={FILES} finished={false} access={access} />
    </QueryClientProvider>,
  );
  return loadDiff;
}

function sectionPaths(): (string | undefined)[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("figure[data-path]"),
    (figure) => figure.dataset.path,
  );
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ChangesTab", () => {
  it("reads the diff of a file only when its section is near the viewport, and only once", async () => {
    const loadDiff = renderChanges();
    expect(loadDiff).not.toHaveBeenCalled();

    near(["src/retry.ts"]);
    expect(await screen.findByText("+line of src/retry.ts")).toBeTruthy();
    expect(loadDiff.mock.calls.map(([, path]) => path)).toEqual(["src/retry.ts"]);
    expect(screen.queryByText("+line of README.md")).toBeNull();

    // Scrolled away, its lines leave the page; back again they come from the cache.
    near(["src/retry.ts"], false);
    expect(screen.queryByText("+line of src/retry.ts")).toBeNull();
    near(["src/retry.ts"]);
    expect(await screen.findByText("+line of src/retry.ts")).toBeTruthy();
    expect(loadDiff).toHaveBeenCalledTimes(1);
  });

  it("stacks the diffs in the order of the tree and filters both by path", () => {
    renderChanges();
    const tree = screen.getByRole("tree", { name: "Changed files" });
    expect(
      within(tree)
        .getAllByRole("treeitem")
        .map((row) => row.dataset.path),
    ).toEqual([
      "docs",
      "docs/banner.png",
      "src",
      "src/ui",
      "src/ui/Banner.tsx",
      "src/retry.ts",
      "README.md",
    ]);
    expect(sectionPaths()).toEqual([
      "docs/banner.png",
      "src/ui/Banner.tsx",
      "src/retry.ts",
      "README.md",
    ]);

    fireEvent.change(screen.getByLabelText("Filter files by path"), { target: { value: "SRC/" } });
    expect(sectionPaths()).toEqual(["src/ui/Banner.tsx", "src/retry.ts"]);
    expect(screen.getByRole("status").textContent).toBe("2 of 4 files");

    fireEvent.change(screen.getByLabelText("Filter files by path"), { target: { value: "nope" } });
    expect(screen.getByText("No changed file has “nope” in its path.")).toBeTruthy();
  });

  it("brings the diff of a file chosen in the tree into view and marks its row", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderChanges();
    const row = screen.getByRole("treeitem", { name: /retry\.ts/ });
    fireEvent.click(row);
    expect(scrollIntoView.mock.contexts).toEqual([section("src/retry.ts")]);
    expect(row.getAttribute("aria-current")).toBe("location");
  });

  it("closes a directory with the left arrow and a file's diff with its caption", () => {
    renderChanges();
    const tree = screen.getByRole("tree", { name: "Changed files" });
    const src = within(tree).getByRole("treeitem", { name: "src" });
    src.focus();
    fireEvent.keyDown(src, { key: "ArrowLeft" });
    expect(src.getAttribute("aria-expanded")).toBe("false");
    expect(within(tree).queryByRole("treeitem", { name: /retry\.ts/ })).toBeNull();
    // The diffs stay: the tree only folds the map.
    expect(sectionPaths()).toHaveLength(4);

    const caption = screen.getByRole("button", { name: "docs/banner.png" });
    expect(screen.getByText("This is a binary file; there is no text diff.")).toBeTruthy();
    fireEvent.click(caption);
    expect(caption.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("This is a binary file; there is no text diff.")).toBeNull();
  });
});
