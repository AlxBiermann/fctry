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
  });
});
