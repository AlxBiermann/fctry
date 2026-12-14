import { z } from "zod";
import { decisionKindSchema } from "../enums.ts";
import { criterionIdSchema, taskIdSchema } from "../ids.ts";
import { nonBlankSchema } from "../schemas/common.ts";
import { decisionSchema } from "../schemas/records.ts";
import { specViewSchema } from "../schemas/spec.ts";
import { commandGroup, defineCommand } from "./define.ts";

const taskId = taskIdSchema.describe("The task id, for example F-3.");
const byId = z.strictObject({ id: taskId });

export const specCommands = commandGroup(
  defineCommand({
    name: "spec.get",
    description:
      "Get a task's spec, its hash, whether it is valid, its parsed criteria and its freeze state.",
    input: byId,
    output: specViewSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "spec.set",
    description:
      "Replace a task's spec Markdown. After freezing, an invalid spec is refused, and a different Proof criteria section is refused unless a human passes criteriaChanged with the reason. While the task waits in a human stage only a human may set it.",
    input: z.strictObject({
      id: taskId,
      markdown: z.string().describe("The whole spec Markdown: Goal, Scope, Proof criteria, ..."),
      criteriaChanged: nonBlankSchema
        .optional()
        .describe("Why frozen proof criteria change; only a human may give it."),
      baseHash: z
        .string()
        .optional()
        .describe(
          "The hash of the spec this edit started from (spec.get); a different current spec is refused with conflict.",
        ),
    }),
    output: specViewSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "spec.remove-criterion",
    description:
      "Remove one proof criterion that cannot be proven, with its proofs; the other criteria keep their ids. Frozen criteria are frozen again without it and need the reason. The last criterion cannot be removed: replace it in the spec instead.",
    input: z.strictObject({
      id: taskId,
      criterion: criterionIdSchema.describe("The criterion's id, like P2."),
      proofIds: z
        .array(nonBlankSchema)
        .optional()
        .describe("Only remove if these are still exactly the proofs of the criterion."),
      reason: nonBlankSchema
        .optional()
        .describe("Why the criterion cannot be proven; required when the criteria are frozen."),
      baseHash: z
        .string()
        .optional()
        .describe(
          "The hash of the spec the removal was chosen on (spec.get); a different current spec is refused with conflict.",
        ),
    }),
    output: specViewSchema,
    mcp: false,
    human: true,
    positional: ["id", "criterion"],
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
      id: taskId,
      kind: decisionKindSchema.describe("decision, term (a glossary entry) or adr."),
      question: z
        .string()
        .optional()
        .describe("The question that was resolved; for a term, the term."),
      answer: nonBlankSchema.describe("The answer; for a term, its definition."),
      ref: z
        .string()
        .optional()
        .describe("For adr the ADR path; else the file that answered the question, if any."),
    }),
    output: decisionSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "decision.ask",
    description:
      "Ask a human one open question of a refine interview. The task shows it under Needs you until a human answers; wait with task.wait and read the answer with decision.list.",
    input: z.strictObject({
      id: taskId,
      question: nonBlankSchema.describe("The question, one or two sentences."),
      recommended: nonBlankSchema
        .optional()
        .describe("Your recommended answer and one sentence why."),
    }),
    output: decisionSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "decision.answer",
    description: "Answer an open question of a task.",
    input: z.strictObject({
      id: taskId,
      decisionId: z.string().min(1).describe("The open question's id, from decision.list."),
      answer: nonBlankSchema.describe("The answer."),
    }),
    output: decisionSchema,
    mcp: false,
    human: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "decision.list",
    description:
      "List a task's decisions, terms, ADRs and open questions (answer null), newest first.",
    input: byId,
    output: z.array(decisionSchema),
    mcp: true,
    positional: ["id"],
  }),
);
