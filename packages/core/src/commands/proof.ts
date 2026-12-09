import { z } from "zod";
import { visualProofKindSchema } from "../enums.ts";
import { criterionIdSchema, taskIdSchema } from "../ids.ts";
import { nonBlankSchema } from "../schemas/common.ts";
import { proofListSchema, proofSchema } from "../schemas/proof.ts";
import { commandGroup, defineCommand } from "./define.ts";

export const proofCommands = commandGroup(
  defineCommand({
    name: "proof.run",
    description:
      "Run one frozen command criterion in the task's worktree, store its transcript and the proof.",
    input: z.strictObject({ id: taskIdSchema, criterion: criterionIdSchema }),
    output: proofSchema,
    mcp: true,
    positional: ["id", "criterion"],
  }),
  defineCommand({
    name: "proof.attach",
    description:
      "Attach a screenshot (png, jpg, jpeg, webp, gif) or video (mp4, webm, mov) of at most 200 MB as proof, optionally for a criterion.",
    input: z.strictObject({
      id: taskIdSchema,
      criterion: criterionIdSchema.optional(),
      kind: visualProofKindSchema,
      path: nonBlankSchema,
      caption: z.string().optional(),
    }),
    output: proofSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "proof.list",
    description: "List a task's frozen criteria, its proofs and the current change key.",
    input: z.strictObject({ id: taskIdSchema }),
    output: proofListSchema,
    mcp: true,
    positional: ["id"],
  }),
);
