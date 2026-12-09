import { z } from "zod";
import { decisionKindSchema } from "../enums.ts";
import { taskIdSchema } from "../ids.ts";
import { nonBlankSchema } from "../schemas/common.ts";
import { decisionSchema } from "../schemas/records.ts";
import { specViewSchema } from "../schemas/spec.ts";
import { commandGroup, defineCommand } from "./define.ts";

const byId = z.strictObject({ id: taskIdSchema });

export const specCommands = commandGroup(
  defineCommand({
    name: "spec.get",
    description:
      "Get a task's spec, whether it is valid, its parsed criteria and its freeze state.",
    input: byId,
    output: specViewSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "spec.set",
    description:
      "Replace a task's spec Markdown. After freezing, a different Proof criteria section is refused unless a human passes criteriaChanged with the reason.",
    input: z.strictObject({
      id: taskIdSchema,
      markdown: z.string(),
      criteriaChanged: nonBlankSchema.optional(),
    }),
    output: specViewSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "spec.freeze",
    description: "Freeze a task's proof criteria (sha256 of the Proof criteria section).",
    input: byId,
    output: specViewSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "decision.add",
    description:
      "Record a resolved question of a refine interview: a decision, a glossary term, or an ADR with its path as ref.",
    input: z.strictObject({
      id: taskIdSchema,
      kind: decisionKindSchema,
      question: z.string().optional(),
      answer: nonBlankSchema,
      ref: z.string().optional(),
    }),
    output: decisionSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "decision.list",
    description: "List a task's decisions, terms and ADRs, newest first.",
    input: byId,
    output: z.array(decisionSchema),
    mcp: true,
    positional: ["id"],
  }),
);
