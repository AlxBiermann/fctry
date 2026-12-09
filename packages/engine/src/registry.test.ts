import { definitions } from "@fctry/core";
import { describe, expect, it } from "vitest";
import { modules } from "./modules.ts";

describe("command registry", () => {
  it("has exactly one module handler per command definition", () => {
    const handled: string[] = modules.flatMap((module) => Object.keys(module.handlers));
    const duplicates = handled.filter((name, index) => handled.indexOf(name) !== index);
    expect(duplicates).toEqual([]);
    expect(new Set(handled)).toEqual(new Set(Object.keys(definitions)));
  });
});
