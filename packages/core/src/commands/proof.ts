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
    input: z.strictObject({
      id: taskIdSchema.describe("The task id, like B-14"),
      criterion: criterionIdSchema.describe(
        "Id of a frozen command criterion, like P1, from the spec's Proof criteria or proof_list",
      ),
    }),
    output: proofSchema,
    mcp: true,
    positional: ["id", "criterion"],
  }),
  defineCommand({
    name: "proof.attach",
    description:
      "Attach a screenshot (png, jpg, jpeg, webp, gif) or video (mp4, webm, mov) of at most 200 MB as proof, optionally for a criterion.",
    input: z.strictObject({
      id: taskIdSchema.describe("The task id, like B-14"),
      criterion: criterionIdSchema
        .optional()
        .describe("Id of the criterion it proves, like P2; leave out for a general proof"),
      kind: visualProofKindSchema.describe("screenshot or video"),
      path: nonBlankSchema.describe("Path of the image or video file on this machine"),
      caption: z.string().optional().describe("One line on what the file shows"),
    }),
    output: proofSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "proof.remove",
    description:
      "Remove one proof of a task and its transcript or attachment. A gate the proof passed has to pass again without it.",
    input: z.strictObject({
      id: taskIdSchema.describe("The task id, like B-14"),
      proof: z.string().min(1).describe("The proof's id, from proof.list"),
      reason: nonBlankSchema.optional().describe("Why the proof is removed, recorded with it"),
    }),
    output: proofSchema,
    mcp: false,
    human: true,
    positional: ["id", "proof"],
  }),
  defineCommand({
    name: "proof.list",
    description: "List a task's frozen criteria, its proofs and the current change key.",
    input: z.strictObject({
      id: taskIdSchema.describe("The task id, like B-14"),
    }),
    output: proofListSchema,
    mcp: true,
    positional: ["id"],
  }),
);
