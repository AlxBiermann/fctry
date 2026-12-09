import type { TaskDetail } from "@fctry/core";
import { describe, expect, it } from "vitest";
import { renderLauncherPrompt } from "./prompt.ts";

const task = {
  id: "B-14",
  title: "Retry on timeout",
  branch: "fctry/b-14-retry-on-timeout",
  worktree_path: "/src/aletha-worktrees/B-14",
  project: { id: "aletha", repoPath: "/src/aletha" },
  pr: null,
} as unknown as TaskDetail;

describe("renderLauncherPrompt", () => {
  it("fills every placeholder the task has a value for", () => {
    expect(
      renderLauncherPrompt("/fctry:continue {task.id} in {task.worktree} on {task.branch}", task),
    ).toBe("/fctry:continue B-14 in /src/aletha-worktrees/B-14 on fctry/b-14-retry-on-timeout");
  });

  it("refuses a placeholder without a value, naming it", () => {
    expect(() => renderLauncherPrompt("/fctry:start {task.id} for {pr.url}", task)).toThrow(
      "The launcher prompt uses {pr.url}, which B-14 has no value for.",
    );
    expect(() => renderLauncherPrompt("{task.nope}", task)).toThrow("{task.nope}");
  });
});
