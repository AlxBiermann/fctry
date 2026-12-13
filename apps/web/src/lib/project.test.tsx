import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isCurrentPath } from "../shell/NavLink.tsx";
import {
  PROJECT_STORAGE_KEY,
  readStoredProject,
  storeProject,
  useRememberedProject,
  withProject,
} from "./project.ts";

beforeEach(() => {
  localStorage.clear();
});
afterEach(cleanup);

function Remember({
  project,
  known,
  restore,
}: {
  project: string | undefined;
  known: readonly string[] | undefined;
  restore: (project: string) => void;
}) {
  useRememberedProject(project, known, restore);
  return null;
}

describe("withProject", () => {
  it("adds the selected project to a link, and leaves it alone without one", () => {
    expect(withProject("/build", "aletha")).toBe("/build?project=aletha");
    expect(withProject("/", "my app")).toBe("/?project=my+app");
    expect(withProject("/stats?days=7", "aletha")).toBe("/stats?days=7&project=aletha");
    expect(withProject("/settings#notifications", "aletha")).toBe(
      "/settings?project=aletha#notifications",
    );
    expect(withProject("/build?project=fctry", "aletha")).toBe("/build?project=fctry");
    expect(withProject("/build", null)).toBe("/build");
    expect(withProject("/build", undefined)).toBe("/build");
  });

  it("keeps a link with the project current for its page", () => {
    expect(isCurrentPath("/build", "/build?project=aletha")).toBe(true);
    expect(isCurrentPath("/build/B-4", "/build?project=aletha")).toBe(true);
    expect(isCurrentPath("/", "/?project=aletha")).toBe(true);
    expect(isCurrentPath("/build", "/?project=aletha")).toBe(false);
  });
});

describe("useRememberedProject", () => {
  it("stores the project a page names and forgets it for All projects", () => {
    const restore = vi.fn();
    const { rerender } = render(<Remember project="aletha" known={["aletha"]} restore={restore} />);
    expect(localStorage.getItem(PROJECT_STORAGE_KEY)).toBe("aletha");
    storeProject(null);
    rerender(<Remember project={undefined} known={["aletha"]} restore={restore} />);
    expect(readStoredProject()).toBeNull();
    expect(restore).not.toHaveBeenCalled();
  });

  it("keeps All projects when navigating back from one project's board", () => {
    const restore = vi.fn();
    const known = ["aletha"];
    const all = <Remember project={undefined} known={known} restore={restore} />;
    const view = render(all);
    view.rerender(<Remember project="aletha" known={known} restore={restore} />);
    expect(readStoredProject()).toBe("aletha");
    view.rerender(all);
    expect(readStoredProject()).toBeNull();
    expect(restore).not.toHaveBeenCalled();
  });

  it("restores the stored project on a page opened without one, once the projects are known", () => {
    storeProject("aletha");
    const restore = vi.fn();
    const { rerender } = render(
      <Remember project={undefined} known={undefined} restore={restore} />,
    );
    expect(restore).not.toHaveBeenCalled();
    rerender(<Remember project={undefined} known={["aletha", "fctry"]} restore={restore} />);
    expect(restore).toHaveBeenCalledWith("aletha");
  });

  it("forgets a stored project that no longer exists instead of restoring it", () => {
    storeProject("gone");
    const restore = vi.fn();
    render(<Remember project={undefined} known={["aletha"]} restore={restore} />);
    expect(restore).not.toHaveBeenCalled();
    expect(readStoredProject()).toBeNull();
  });
});
