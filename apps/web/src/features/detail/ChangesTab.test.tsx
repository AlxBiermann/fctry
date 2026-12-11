import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
  type MockInstance,
} from "vitest";
import { ChangesTab } from "./ChangesTab.tsx";
import { imageTypeOf } from "./imageDiff.ts";
import type { DiffFiles, FileAccess } from "./types.ts";

const FILES: DiffFiles = {
  worktree: true,
  mergeBase: "8d2c4b6a0e1f3a5c7e9b1d3f5a7c9e1b3d5f7a9c",
  changeKey: "key-1",
  files: [
    { path: "src/retry.ts", status: "M", added: 1, removed: 1, binary: false },
    { path: "README.md", status: "M", added: 1, removed: 0, binary: false },
    { path: "src/ui/Banner.tsx", status: "A", added: 1, removed: 0, binary: false },
    { path: "docs/banner.bin", status: "?", added: 0, removed: 0, binary: true },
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

/** Decodes every source as a 4 × 2 image, at once or, while `hold` is set, when the test says so. */
class FakeImage {
  static hold = false;
  static waiting: FakeImage[] = [];
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 4;
  naturalHeight = 2;
  #src = "";
  get src() {
    return this.#src;
  }
  set src(url: string) {
    this.#src = url;
    if (FakeImage.hold) FakeImage.waiting.push(this);
    else queueMicrotask(() => this.onload?.());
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

function renderChanges(files: DiffFiles = FILES) {
  const loadDiff = vi.fn<FileAccess["loadDiff"]>((_taskId, path) =>
    Promise.resolve({ path, diff: `@@ -1 +1 @@\n+line of ${path}\n`, lines: 2 }),
  );
  // Typed by the extension, as the daemon's `loadImage` types it.
  const loadImage = vi.fn<FileAccess["loadImage"]>((_taskId, path) =>
    Promise.resolve(new Blob(["x"], { type: imageTypeOf(path) ?? "" })),
  );
  const access: FileAccess = {
    artifactUrl: () => "",
    loadTranscript: () => Promise.resolve(""),
    loadDiff,
    loadImage,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = (shown: DiffFiles) => (
    <QueryClientProvider client={client}>
      <ChangesTab taskId="B-14" files={shown} finished={false} access={access} />
    </QueryClientProvider>
  );
  const { rerender } = render(page(files));
  /** Shows the tab again with another file list, as after the worktree changed. */
  const update = (next: DiffFiles) => {
    rerender(page(next));
  };
  return { loadDiff, loadImage, update };
}

/** The sides `loadImage` was asked for, sorted. */
function sidesLoaded(loadImage: Mock<FileAccess["loadImage"]>): string[] {
  return loadImage.mock.calls.map(([, , side]) => side).sort();
}

/** A tab with the one changed file `entry`. */
function only(entry: DiffFiles["files"][number]): DiffFiles {
  return { ...FILES, files: [entry] };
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
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("ChangesTab", () => {
  it("reads the diff of a file only when its section is near the viewport, and only once", async () => {
    const { loadDiff } = renderChanges();
    expect(loadDiff).not.toHaveBeenCalled();

    near(["src/retry.ts"]);
    expect(await screen.findByText("line of src/retry.ts")).toBeTruthy();
    expect(loadDiff.mock.calls.map(([, path]) => path)).toEqual(["src/retry.ts"]);
    expect(screen.queryByText("line of README.md")).toBeNull();

    // Scrolled away, its lines leave the page; back again they come from the cache.
    near(["src/retry.ts"], false);
    expect(screen.queryByText("line of src/retry.ts")).toBeNull();
    near(["src/retry.ts"]);
    expect(await screen.findByText("line of src/retry.ts")).toBeTruthy();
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
      "docs/banner.bin",
      "src",
      "src/ui",
      "src/ui/Banner.tsx",
      "src/retry.ts",
      "README.md",
    ]);
    expect(sectionPaths()).toEqual([
      "docs/banner.bin",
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

    const caption = screen.getByRole("button", { name: "docs/banner.bin" });
    expect(screen.getByText("This is a binary file; there is no text diff.")).toBeTruthy();
    fireEvent.click(caption);
    expect(caption.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("This is a binary file; there is no text diff.")).toBeNull();
  });

  describe("images", () => {
    let createObjectURL: MockInstance<(blob: Blob) => string>;
    const shot = (status: string): DiffFiles["files"][number] => ({
      path: "docs/shot.png",
      status,
      added: 0,
      removed: 0,
      binary: true,
    });

    beforeEach(() => {
      FakeImage.hold = false;
      FakeImage.waiting = [];
      vi.stubGlobal("Image", FakeImage);
      createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fake");
      vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    });

    it("compares both sides of a changed image and remembers the chosen comparison", async () => {
      const { loadImage } = renderChanges(only(shot("M")));
      expect(loadImage).not.toHaveBeenCalled();
      near(["docs/shot.png"]);
      const group = await screen.findByRole("group", { name: "Image comparison" });
      expect(sidesLoaded(loadImage)).toEqual(["new", "old"]);
      expect(
        within(group)
          .getAllByRole("button")
          .map((button) => button.textContent),
      ).toEqual(["Side by side", "Swipe", "Difference", "Flip", "Onion skin"]);
      expect(
        within(group).getByRole("button", { name: "Side by side" }).getAttribute("aria-pressed"),
      ).toBe("true");
      expect(screen.getByAltText("docs/shot.png before")).toBeTruthy();
      expect(screen.getByAltText("docs/shot.png after").getAttribute("src")).toBe("blob:fake");

      fireEvent.click(within(group).getByRole("button", { name: "Swipe" }));
      expect(screen.getByLabelText("Swipe position")).toBeTruthy();
      expect(localStorage.getItem("fctry.imageDiff")).toBe("swipe");
    });

    it("shows an untracked image alone, without asking for a before side", async () => {
      const { loadImage } = renderChanges(only(shot("?")));
      near(["docs/shot.png"]);
      expect(await screen.findByAltText("docs/shot.png after")).toBeTruthy();
      expect(sidesLoaded(loadImage)).toEqual(["new"]);
      expect(screen.queryByRole("group", { name: "Image comparison" })).toBeNull();
    });

    it("asks again only for the side that failed", async () => {
      const { loadImage } = renderChanges(only(shot("?")));
      loadImage.mockRejectedValueOnce(new Error("The image answered 500."));
      near(["docs/shot.png"]);
      expect(await screen.findByText("The image answered 500.")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Load image again" }));
      expect(await screen.findByAltText("docs/shot.png after")).toBeTruthy();
      expect(sidesLoaded(loadImage)).toEqual(["new", "new"]);
    });

    it("drops the after image once the file is deleted in the worktree", async () => {
      const { update } = renderChanges(only(shot("M")));
      near(["docs/shot.png"]);
      expect(await screen.findByRole("group", { name: "Image comparison" })).toBeTruthy();

      update({ ...only(shot("D")), changeKey: "key-2" });
      expect(await screen.findByAltText("docs/shot.png before")).toBeTruthy();
      expect(screen.queryByAltText("docs/shot.png after")).toBeNull();
      expect(screen.queryByRole("group", { name: "Image comparison" })).toBeNull();
    });

    it("keeps showing the images while the new ones decode", async () => {
      const { loadImage, update } = renderChanges(only(shot("M")));
      near(["docs/shot.png"]);
      expect(await screen.findByRole("group", { name: "Image comparison" })).toBeTruthy();

      FakeImage.hold = true;
      update({ ...only(shot("M")), changeKey: "key-2" });
      // While the new blobs load, and then while they decode, the old images stay.
      expect(screen.queryByText("Loading image.")).toBeNull();
      await waitFor(() => {
        expect(FakeImage.waiting).toHaveLength(2);
      });
      expect(loadImage).toHaveBeenCalledTimes(4);
      expect(screen.queryByText("Loading image.")).toBeNull();
      expect(screen.getByAltText("docs/shot.png before")).toBeTruthy();
      expect(screen.getByAltText("docs/shot.png after")).toBeTruthy();
    });

    it("shows the source diff of an SVG until the image is asked for", async () => {
      const { loadDiff, loadImage } = renderChanges(
        only({ path: "icons/logo.svg", status: "M", added: 2, removed: 2, binary: false }),
      );
      near(["icons/logo.svg"]);
      expect(await screen.findByText("line of icons/logo.svg")).toBeTruthy();
      expect(loadDiff).toHaveBeenCalledTimes(1);
      expect(loadImage).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "Show image" }));
      expect(await screen.findByRole("group", { name: "Image comparison" })).toBeTruthy();
      expect(sidesLoaded(loadImage)).toEqual(["new", "old"]);
      expect(screen.getByRole("button", { name: "Show source" })).toBeTruthy();
      // An SVG never gets a `blob:` URL, which would run it on the daemon's origin in a tab.
      expect(screen.getByAltText("icons/logo.svg after").getAttribute("src")).toMatch(
        /^data:image\/svg\+xml/,
      );
      expect(createObjectURL).not.toHaveBeenCalled();
    });
  });
});
