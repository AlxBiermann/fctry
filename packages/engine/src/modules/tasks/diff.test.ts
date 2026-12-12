import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boardSchema } from "@fctry/core";
import type { Brief, DiffFileEntry } from "@fctry/core";
import { SPEC, fixture, gitIn } from "./test-helpers.ts";
import type { Fixture } from "./test-helpers.ts";

let f: Fixture;

beforeEach(async () => {
  f = await fixture();
});

afterEach(async () => {
  vi.useRealTimers();
  await f.cleanup();
});

/** A started build task in its working stage, with its worktree path and branch. */
async function startedTask(): Promise<{ id: string; worktree: string; branch: string }> {
  await f.call("project.add", { path: f.repo });
  const { id } = await f.call<{ id: string }>("task.create", {
    project: "demo",
    kind: "build",
    title: "Retry on timeout",
    spec: SPEC,
  });
  const worktree = (await f.call<Brief>("task.start", { id }, "agent")).task.worktree;
  return { id, worktree: worktree?.path ?? "", branch: worktree?.branch ?? "" };
}

async function cardDiff(id: string) {
  return boardSchema
    .parse(await f.call("board.get", { area: "build" }))
    .columns.flatMap((column) => column.cards)
    .find((card) => card.id === id)?.diff;
}

describe("untracked file counts", () => {
  it("counts lines in chunks, checks only git's binary prefix and never follows a symlink", async () => {
    const { id, worktree } = await startedTask();
    writeFileSync(join(worktree, "empty.txt"), "");
    writeFileSync(join(worktree, "short.txt"), "a\nb");
    // Longer than one read buffer, so a line runs across chunk boundaries.
    writeFileSync(join(worktree, "long.txt"), `${"x\n".repeat(70_000)}tail`);
    // A NUL after the first 8000 bytes is text to git.
    writeFileSync(
      join(worktree, "late-nul.txt"),
      Buffer.concat([Buffer.from("y\n".repeat(4500)), Buffer.from([0, 10])]),
    );
    writeFileSync(join(worktree, "early-nul.bin"), Buffer.from([1, 2, 10, 0, 10, 3]));
    writeFileSync(join(f.root, "outside.txt"), "one\ntwo\nthree\n");
    symlinkSync(join(f.root, "outside.txt"), join(worktree, "link.txt"));

    const { files } = await f.call<{ files: DiffFileEntry[] }>("diff.files", { id });
    const byPath = Object.fromEntries(files.map((file) => [file.path, file]));
    expect(byPath).toMatchObject({
      "empty.txt": { status: "?", added: 0, binary: false },
      "short.txt": { added: 2, binary: false },
      "long.txt": { added: 70_001, binary: false },
      "late-nul.txt": { added: 4501, binary: false },
      "early-nul.bin": { added: 0, binary: true },
      // The link's target text, as git stores it, not the three lines of the file it names.
      "link.txt": { added: 1, binary: false },
    });
    // Untracked entries keep git's sorted order whichever worker scanned them.
    expect(files.map((file) => file.path)).toEqual([...files.map((file) => file.path)].sort());
    expect(await cardDiff(id)).toEqual({ added: 74_505, removed: 0, files: 6 });
  });

  it("counts many untracked files with a bounded number of workers", async () => {
    const { id, worktree } = await startedTask();
    for (let index = 0; index < 60; index += 1) {
      writeFileSync(join(worktree, `f${String(index).padStart(2, "0")}.txt`), "1\n".repeat(index));
    }
    const { files } = await f.call<{ files: DiffFileEntry[] }>("diff.files", { id });
    expect(files.map((file) => file.added)).toEqual(Array.from({ length: 60 }, (_, i) => i));
  });
});

describe("card diff cache", () => {
  it("does not recount for a note, and recounts once the cached count is older than 10 s", async () => {
    const { id, worktree } = await startedTask();
    expect(await cardDiff(id)).toEqual({ added: 0, removed: 0, files: 0 });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    // An untracked file changes no git file: the cache cannot see it.
    writeFileSync(join(worktree, "a.txt"), "one\n");
    await f.call("task.note", { id, text: "Looking at a.txt" });
    expect(await cardDiff(id)).toEqual({ added: 0, removed: 0, files: 0 });
    vi.setSystemTime(Date.now() + 10_001);
    // Past the cache's age the board waits for new counts, never shows the stale ones.
    expect(await cardDiff(id)).toEqual({ added: 1, removed: 0, files: 1 });
  });

  it("recounts right away when a human changes the base ref", async () => {
    const { id, worktree, branch } = await startedTask();
    writeFileSync(join(worktree, "a.txt"), "one\n");
    gitIn(worktree, "add", "a.txt");
    gitIn(worktree, "commit", "-q", "-m", "a");
    expect(await cardDiff(id)).toEqual({ added: 1, removed: 0, files: 1 });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    // Against its own branch the committed change is no longer part of the diff.
    await f.call("task.update", { id, worktree: { baseRef: branch } }, "cli");
    expect(await cardDiff(id)).toEqual({ added: 0, removed: 0, files: 0 });
  });
});
