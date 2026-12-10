import { z } from "zod";
import { describe, expect, it } from "vitest";
import { definitions } from "./index.ts";

// The Command registry table of docs/spec.md; `*` marks a command that is not an MCP tool.
const SPEC_TABLE = `
project.list project.add project.get project.update* project.remove
task.create task.import task.list task.get task.start task.advance task.pause task.continue task.wait task.update task.note task.resolve* task.cancel*
spec.get spec.set spec.freeze decision.add decision.list
gate.run gate.get gate.config*
proof.run proof.attach proof.list
review.submit review.resolve review.get review.select*
feedback.add feedback.resolve
pr.set
diff.files* diff.file*
plugin.list plugin.get plugin.add plugin.scaffold plugin.validate plugin.enable plugin.disable plugin.reload plugin.remove plugin.action plugin.approve*
skill.list skill.read
correction.add correction.list correction.classify correction.report correction.rule error.report error.list* error.resolve*
dashboard.get* board.get* stats.get
herdr.status* herdr.launch* herdr.focus*
settings.get* settings.set* settings.agents*
`;

const entries = SPEC_TABLE.trim()
  .split(/\s+/)
  .map((token) => ({ name: token.replace("*", ""), mcp: !token.endsWith("*") }));

describe("command definitions", () => {
  it("hold exactly the commands of the spec's registry table", () => {
    expect(Object.keys(definitions).sort()).toEqual(entries.map((entry) => entry.name).sort());
  });

  it("expose a command as an MCP tool unless the spec stars it", () => {
    const byName: Record<string, { mcp: boolean }> = definitions;
    for (const entry of entries)
      expect([entry.name, byName[entry.name]?.mcp]).toEqual([entry.name, entry.mcp]);
  });

  it("are keyed by their own name and name only input keys as positional", () => {
    for (const [key, definition] of Object.entries(definitions)) {
      expect(definition.name).toBe(key);
      const shape = definition.input instanceof z.ZodObject ? definition.input.shape : undefined;
      for (const positional of definition.positional ?? []) {
        expect([key, shape !== undefined && positional in shape]).toEqual([key, true]);
      }
    }
  });

  it("mark task.resolve and plugin.approve as human-only", () => {
    expect(definitions["task.resolve"].human).toBe(true);
    expect(definitions["plugin.approve"].human).toBe(true);
  });

  it("reject a review that contradicts its verdict", () => {
    const input = definitions["review.submit"].input;
    const finding = { severity: "major", file: "src/a.ts", line: 3, summary: "Leaks the token." };
    expect(
      input.safeParse({ id: "B-1", sessionId: "s", verdict: "changes-requested", findings: [] })
        .success,
    ).toBe(false);
    expect(
      input.safeParse({ id: "B-1", sessionId: "s", verdict: "approve", findings: [finding] })
        .success,
    ).toBe(false);
    expect(
      input.safeParse({
        id: "B-1",
        sessionId: "s",
        verdict: "changes-requested",
        findings: [finding],
      }).success,
    ).toBe(true);
  });

  it("accept only the spec's resolution forms", () => {
    const input = definitions["review.resolve"].input;
    const parse = (resolution: string) =>
      input.safeParse({ id: "B-1", finding: "R1-F1", resolution }).success;
    expect(["fixed", "ticket:linear:ABC-1", "wontfix: out of scope"].map(parse)).toEqual([
      true,
      true,
      true,
    ]);
    expect(["Fixed", "ticket:", "wontfix:", "wontfix:  "].map(parse)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});
