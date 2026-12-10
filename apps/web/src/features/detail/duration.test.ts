import { describe, expect, it } from "vitest";
import { runDuration } from "./duration.ts";

describe("runDuration", () => {
  it.each([
    [7, "7 ms"],
    [1240, "1.2 s"],
    [2000, "2 s"],
    [9_960, "10 s"],
    [59_000, "59 s"],
    [60_000, "1 min"],
    [65_000, "1 min 5 s"],
    [1_200_000, "20 min"],
    [3 * 3_600_000, "3 h"],
    [3 * 3_600_000 + 5 * 60_000 + 20_000, "3 h 5 min"],
  ])("says %d ms as %s", (ms, text) => {
    expect(runDuration(ms)).toBe(text);
  });
});
