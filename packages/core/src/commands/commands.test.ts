import { z } from "zod";
import { describe, expect, it } from "vitest";
import { defineCommand, definitions } from "./index.ts";

// The Command registry table of docs/spec.md; `*` marks a command that is not an MCP tool.
const SPEC_TABLE = `
project.list project.browse* project.add project.get project.update* project.remove*
task.create task.import task.list task.get task.events task.start task.advance task.pause task.continue task.wait task.update task.note task.resolve* task.override* task.cancel* task.reopen*
spec.get spec.set spec.remove-criterion* spec.freeze decision.add decision.ask decision.answer* decision.list
gate.run gate.get gate.config gate.init*
proof.run proof.attach proof.remove* proof.list
review.submit review.resolve review.get review.select*
feedback.add feedback.resolve
pr.set
diff.files* diff.file*
plugin.list plugin.get plugin.add plugin.scaffold plugin.validate plugin.enable plugin.disable plugin.reload plugin.remove plugin.action* plugin.approve* plugin.file* plugin.settings plugin.configure* plugin.run* signal.send*
skill.list skill.read
correction.add correction.list correction.classify correction.report correction.rule error.report error.list* error.resolve*
dashboard.get* board.get* stats.get
agent.list* agent.inspect* agent.start* agent.prompt* agent.steer* agent.follow-up* agent.respond* agent.answer* agent.interrupt* agent.pause* agent.resume* agent.detach* agent.stop*
t3.status* t3.check* t3.connect* t3.disconnect*
herdr.status* herdr.launch* herdr.focus*
settings.get* settings.set* settings.agents*
release.status*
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

  it("mark task.resolve, plugin.approve and the admin commands as human-only", () => {
    for (const name of [
      "task.resolve",
      "task.override",
      "plugin.approve",
      "project.update",
      "project.remove",
      "settings.set",
      "agent.start",
      "agent.respond",
      "agent.answer",
      "t3.status",
      "t3.check",
      "t3.connect",
      "t3.disconnect",
      "agent.stop",
      "agent.detach",
    ] as const) {
      expect([name, definitions[name].human]).toEqual([name, true]);
    }
  });

  it("never expose a human-only command as an MCP tool", () => {
    const byName: Record<string, { mcp: boolean; human?: true }> = definitions;
    const offered = Object.entries(byName).filter(([, d]) => d.human === true && d.mcp);
    expect(offered.map(([name]) => name)).toEqual([]);
    defineCommand({
      name: "demo.human",
      description: "A human-only command.",
      input: z.strictObject({}),
      output: z.null(),
      mcp: false,
      human: true,
    });
    defineCommand({
      name: "demo.both",
      description: "Offered to agents, callable only by humans.",
      input: z.strictObject({}),
      output: z.null(),
      mcp: true,
      // @ts-expect-error A human-only command cannot be an MCP tool.
      human: true,
    });
  });

  it("describe every input field: the MCP parameter description and the CLI option help", () => {
    const missing: string[] = [];
    for (const definition of Object.values(definitions)) {
      const input: z.ZodType = definition.input;
      const schema = input.toJSONSchema({ io: "input", unrepresentable: "any" }) as {
        properties?: Record<string, { description?: string }>;
      };
      for (const [key, property] of Object.entries(schema.properties ?? {})) {
        if (!property.description) missing.push(`${definition.name}.${key}`);
      }
    }
    expect(missing).toEqual([]);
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
