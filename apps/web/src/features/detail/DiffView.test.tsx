import { DIFF_PREVIEW_LINES } from "@fctry/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DiffView, diffRows } from "./DiffView.tsx";

function diffOf(lines: number): string {
  return `${Array.from({ length: lines }, (_, i) => `+line ${String(i + 1)}`).join("\n")}\n`;
}

function shownLines(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll("pre span[data-k]"), (line) =>
    line.textContent.replace(/^added: /, ""),
  );
}

afterEach(cleanup);

describe("DiffView", () => {
  it("shows the first 2000 lines of a longer diff and the whole diff on request", () => {
    const { container } = render(<DiffView path="a.ts" diff={diffOf(2500)} />);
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
    const { container } = render(<DiffView path="a.ts" diff={diffOf(DIFF_PREVIEW_LINES)} />);
    expect(shownLines(container)).toHaveLength(DIFF_PREVIEW_LINES);
    expect(screen.queryByRole("button", { name: "Show whole diff" })).toBeNull();
  });

  it("counts only the shown lines towards the preview, not git's file header", () => {
    const header =
      "diff --git a/a.ts b/a.ts\nindex 3b18e51..a6f20c4 100644\n--- a/a.ts\n+++ b/a.ts\n";
    render(
      <DiffView
        path="a.ts"
        diff={`${header}@@ -0,0 +1,1999 @@\n${diffOf(DIFF_PREVIEW_LINES - 1)}`}
      />,
    );
    expect(screen.queryByRole("button", { name: "Show whole diff" })).toBeNull();
  });

  it("marks added, removed and hunk lines in a region named by the path, without the header", () => {
    const { container } = render(
      <DiffView
        path="a.ts"
        diff={
          "diff --git a/a.ts b/a.ts\nindex 3b18e51..a6f20c4 100644\n--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n same\n"
        }
      />,
    );
    const region = screen.getByRole("region", { name: "Diff of a.ts" });
    expect(region.tabIndex).toBe(0);
    const kinds = Array.from(
      container.querySelectorAll<HTMLElement>("pre span[data-k]"),
      (line) => line.dataset.k,
    );
    expect(kinds).toEqual(["hunk", "del", "add", "ctx"]);
    expect(shownLines(container)[0]).toBe("@@ -1,2 +1,2 @@");
  });

  it("sets only the sign of a changed line apart, so the code keeps the machine text colour", () => {
    const { container } = render(
      <DiffView path="a.ts" diff={"@@ -1 +1 @@\n-old\n+new\n same\n"} />,
    );
    const lines = Array.from(container.querySelectorAll<HTMLElement>("pre span[data-k]"));
    const signs = lines.map((line) => line.querySelector("[class*=sign]")?.textContent ?? null);
    expect(signs).toEqual([null, "-", "+", null]);
    // The code is a text node of the line itself, not a coloured element.
    expect(lines[2]?.lastChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(lines[2]?.lastChild?.textContent).toBe("new");
  });
});

describe("diffRows", () => {
  it("numbers lines across two hunks and leaves the no-newline marker unnumbered", () => {
    const rows = diffRows([
      "diff --git a/retry.ts b/retry.ts",
      "index 3b18e51..a6f20c4 100644",
      "--- a/retry.ts",
      "+++ b/retry.ts",
      "@@ -8,3 +8,4 @@ import { log }",
      " keep",
      "-old",
      "+new",
      "+more",
      " end",
      "@@ -40,2 +41,2 @@",
      " last",
      "-x",
      "\\ No newline at end of file",
      "+y",
      "\\ No newline at end of file",
    ]);
    expect(rows.map(({ kind, old, new: next }) => [kind, old, next])).toEqual([
      ["hunk", undefined, undefined],
      ["ctx", 8, 8],
      ["del", 9, undefined],
      ["add", undefined, 9],
      ["add", undefined, 10],
      ["ctx", 10, 11],
      ["hunk", undefined, undefined],
      ["ctx", 40, 41],
      ["del", 41, undefined],
      ["meta", undefined, undefined],
      ["add", undefined, 42],
      ["meta", undefined, undefined],
    ]);
  });

  it("shows the gutter numbers as data attributes of the line, not as its text", () => {
    const { container } = render(<DiffView path="a.ts" diff={"@@ -3 +3,2 @@\n kept\n+added\n"} />);
    const lines = Array.from(container.querySelectorAll<HTMLElement>("pre span[data-k]"));
    expect(lines.map((line) => [line.dataset.o, line.dataset.n])).toEqual([
      [undefined, undefined],
      ["3", "3"],
      [undefined, "4"],
    ]);
    expect(shownLines(container)).toEqual(["@@ -3 +3,2 @@", " kept", "+added"]);
  });

  it("keeps header lines the caption does not say, and reads --- and +++ after a hunk as changes", () => {
    const rows = diffRows([
      "diff --git a/notes.md b/notes.md",
      "old mode 100644",
      "new mode 100755",
      "--- a/notes.md",
      "+++ b/notes.md",
      "@@ -1,3 +1,3 @@",
      "--- old rule",
      "+++ new rule",
      " kept",
      "diff --git a/b.md b/b.md",
      "deleted file mode 100644",
      "--- a/b.md",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-x",
      "diff --git a/logo.png b/logo.png",
      "new file mode 100644",
      "index 0000000..3b18e51",
      "Binary files /dev/null and b/logo.png differ",
    ]);
    expect(rows.map((row) => [row.kind, row.text])).toEqual([
      ["meta", "old mode 100644"],
      ["meta", "new mode 100755"],
      ["hunk", "@@ -1,3 +1,3 @@"],
      ["del", "--- old rule"],
      ["add", "+++ new rule"],
      ["ctx", " kept"],
      ["meta", "deleted file mode 100644"],
      ["hunk", "@@ -1 +0,0 @@"],
      ["del", "-x"],
      ["meta", "new file mode 100644"],
      ["meta", "Binary files /dev/null and b/logo.png differ"],
    ]);
  });
});
