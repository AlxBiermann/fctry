import { describe, expect, it } from "vitest";
import { harnessArgv, splitCommandLine } from "./command-line.ts";
import { harnessSchema } from "./schemas/common.ts";

describe("splitCommandLine", () => {
  it.each([
    ["claude", ["claude"]],
    ["  codex   --model  o3 ", ["codex", "--model", "o3"]],
    [`claude --append-system-prompt 'say "hi"'`, ["claude", "--append-system-prompt", 'say "hi"']],
    [`a "b \\"c\\" \\\\ \\n" d`, ["a", 'b "c" \\ \\n', "d"]],
    [String.raw`a\ b c\'d`, ["a b", "c'd"]],
    [`x ''`, ["x", ""]],
    [`pre'mid'"end"`, ["premidend"]],
  ])("splits %s", (line, words) => {
    expect(splitCommandLine(line)).toEqual(words);
  });

  it.each([`claude 'open`, `claude "open`, "claude \\"])("refuses %s", (line) => {
    expect(splitCommandLine(line)).toBeNull();
  });
});

describe("harness", () => {
  it("refuses a line without a program", () => {
    expect(harnessSchema.safeParse("''").success).toBe(false);
    expect(harnessSchema.safeParse("   ").success).toBe(false);
    expect(harnessSchema.safeParse(`codex "o3`).success).toBe(false);
    expect(() => harnessArgv("'' claude")).toThrow(/is not a command/);
  });

  it("gives the program first", () => {
    expect(harnessArgv("codex --model o3")).toEqual(["codex", "--model", "o3"]);
  });
});
