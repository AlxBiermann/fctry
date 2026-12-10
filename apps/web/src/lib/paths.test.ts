import { describe, expect, it } from "vitest";
import { ABSOLUTE_PATH_PROBLEM, pathProblem, withoutPathPrefix } from "./paths.ts";

describe("pathProblem", () => {
  it("accepts only an absolute path and names the empty case", () => {
    expect(pathProblem("/Users/you/src/app", "Type a path.")).toBeNull();
    expect(pathProblem("", "Type a path.")).toBe("Type a path.");
    for (const path of ["src/app", "./app", "../app", "~/src/app", "C:app"]) {
      expect(pathProblem(path, "Type a path.")).toBe(ABSOLUTE_PATH_PROBLEM);
    }
  });

  it("drops only a leading path: prefix", () => {
    expect(withoutPathPrefix("path: /tmp/x is not a directory")).toBe("/tmp/x is not a directory");
    expect(withoutPathPrefix("Project x already has /tmp/x. path: y")).toBe(
      "Project x already has /tmp/x. path: y",
    );
  });
});
