import type { DiffFileEntry } from "@fctry/core";
import { describe, expect, it } from "vitest";
import { buildTree, filesOf, rowsOf } from "./fileTree.ts";

const entry = (path: string): DiffFileEntry => ({
  path,
  status: "M",
  added: 1,
  removed: 0,
  binary: false,
});

const NODES = buildTree(
  [
    "zeta.md",
    "src/ui/deep/Banner.tsx",
    "src/retry.ts",
    "docs/adr/0001.md",
    "src/retry.test.ts",
  ].map(entry),
);

function drawn(closed: string[] = []): string[] {
  return rowsOf(NODES, new Set(closed)).map(
    ({ node, level }) => `${"  ".repeat(level - 1)}${node.name}`,
  );
}

describe("file tree", () => {
  it("lists directories before files by name and folds a chain of lone directories into one row", () => {
    expect(drawn()).toEqual([
      "docs/adr",
      "  0001.md",
      "src",
      "  ui/deep",
      "    Banner.tsx",
      "  retry.test.ts",
      "  retry.ts",
      "zeta.md",
    ]);
  });

  it("orders the files as the rows are, whatever order git listed them in", () => {
    expect(filesOf(NODES).map((file) => file.path)).toEqual([
      "docs/adr/0001.md",
      "src/ui/deep/Banner.tsx",
      "src/retry.test.ts",
      "src/retry.ts",
      "zeta.md",
    ]);
  });

  it("hides what lies below a closed directory, also a folded one", () => {
    expect(drawn(["src"])).toEqual(["docs/adr", "  0001.md", "src", "zeta.md"]);
    expect(drawn(["src/ui/deep"])).toEqual([
      "docs/adr",
      "  0001.md",
      "src",
      "  ui/deep",
      "  retry.test.ts",
      "  retry.ts",
      "zeta.md",
    ]);
  });
});
