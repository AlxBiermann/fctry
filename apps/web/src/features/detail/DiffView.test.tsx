import { DIFF_PREVIEW_LINES } from "@fctry/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DiffView, lineKinds } from "./DiffView.tsx";

function diffOf(lines: number): string {
  return `${Array.from({ length: lines }, (_, i) => `+line ${String(i + 1)}`).join("\n")}\n`;
}

function shownLines(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll("pre > span[data-k]"), (line) =>
    line.textContent.replace(/^added: /, ""),
  );
}

afterEach(cleanup);

describe("DiffView", () => {
  it("shows the first 2000 lines of a longer diff and the whole diff on request", () => {
    const { container } = render(<DiffView path="big.json" diff={diffOf(2500)} />);
    const preview = shownLines(container);
    expect(preview).toHaveLength(DIFF_PREVIEW_LINES);
    expect(preview.at(-1)).toBe(`+line ${String(DIFF_PREVIEW_LINES)}`);
    expect(screen.getByText(/Showing the first 2000 of 2500 lines/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show whole diff" }));
    const whole = shownLines(container);
    expect(whole).toHaveLength(2500);
    expect(whole.at(-1)).toBe("+line 2500");
    expect(screen.queryByRole("button", { name: "Show whole diff" })).toBeNull();
  });

  it("shows a diff of exactly 2000 lines whole, without the button", () => {
    const { container } = render(<DiffView path="edge.json" diff={diffOf(DIFF_PREVIEW_LINES)} />);
    expect(shownLines(container)).toHaveLength(DIFF_PREVIEW_LINES);
    expect(screen.queryByRole("button", { name: "Show whole diff" })).toBeNull();
  });

  it("marks added, removed and hunk lines, and does not mistake file headers for changes", () => {
    const { container } = render(
      <DiffView
        path="a.ts"
        diff={"--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n same\n"}
      />,
    );
    const kinds = Array.from(
      container.querySelectorAll<HTMLElement>("pre > span[data-k]"),
      (line) => line.dataset.k,
    );
    expect(kinds).toEqual(["meta", "meta", "hunk", "del", "add", "ctx"]);
  });

  it("reads --- and +++ as file names only before a section's first hunk", () => {
    const diff = [
      "diff --git a/notes.md b/notes.md",
      "--- a/notes.md",
      "+++ b/notes.md",
      "@@ -1,3 +1,3 @@",
      "--- old rule",
      "+++ new rule",
      " kept",
      "\\ No newline at end of file",
      "diff --git a/b.md b/b.md",
      "--- a/b.md",
      "+++ b/b.md",
      "@@ -1 +1 @@",
      "-x",
    ];
    expect(lineKinds(diff)).toEqual([
      "meta",
      "meta",
      "meta",
      "hunk",
      "del",
      "add",
      "ctx",
      "meta",
      "meta",
      "meta",
      "meta",
      "hunk",
      "del",
    ]);
  });
});
