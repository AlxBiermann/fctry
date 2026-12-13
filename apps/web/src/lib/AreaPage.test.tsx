import { describe, expect, it } from "vitest";
import { validateAreaSearch } from "./AreaPage.tsx";

describe("validateAreaSearch", () => {
  it("keeps the process and the board filter, drops what is not valid", () => {
    expect(validateAreaSearch({ process: "core/fix", q: "claude paused" })).toEqual({
      process: "core/fix",
      q: "claude paused",
    });
    expect(validateAreaSearch({ process: "not a ref", q: "  " })).toEqual({});
    expect(validateAreaSearch({ q: 3 })).toEqual({});
    expect(validateAreaSearch({ new: "1", q: "paused" })).toEqual({ new: 1, q: "paused" });
    expect(validateAreaSearch({ new: 0 })).toEqual({});
  });

  it("keeps Mergeable only and Group by dependency, drops other values", () => {
    expect(validateAreaSearch({ mergeable: "1", group: "dependency" })).toEqual({
      mergeable: 1,
      group: "dependency",
    });
    expect(validateAreaSearch({ mergeable: 1, group: "stage" })).toEqual({ mergeable: 1 });
    expect(validateAreaSearch({ mergeable: "true", group: "project" })).toEqual({});
  });
});
