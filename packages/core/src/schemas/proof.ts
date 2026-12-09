import { z } from "zod";
import { proofKindSchema } from "../enums.ts";
import { timestampSchema } from "./common.ts";
import { proofCriterionSchema } from "./spec.ts";

/** A row of `proofs`: a command run or an attached screenshot or video. */
export const proofSchema = z.strictObject({
  id: z.string(),
  taskId: z.string(),
  /** The criterion it proves; null for an attachment without one. */
  criterionId: z.string().nullable(),
  kind: proofKindSchema,
  claim: z.string().nullable(),
  command: z.string().nullable(),
  expectExit: z.int().nullable(),
  expectOutput: z.string().nullable(),
  exitCode: z.int().nullable(),
  passed: z.boolean(),
  /** Relative to the home directory: `transcripts/<taskId>/<proofId>.txt`. */
  transcriptPath: z.string().nullable(),
  /** Relative to the home directory: `artifacts/<taskId>/<sha256>.<ext>`. */
  artifactPath: z.string().nullable(),
  mime: z.string().nullable(),
  caption: z.string().nullable(),
  changeKey: z.string().nullable(),
  createdAt: timestampSchema,
});
export type Proof = z.infer<typeof proofSchema>;

/** `proof.list`: the frozen criteria, every proof (newest first) and the current change key. */
export const proofListSchema = z.strictObject({
  criteria: z.array(proofCriterionSchema),
  proofs: z.array(proofSchema),
  changeKey: z.string().nullable(),
});
export type ProofList = z.infer<typeof proofListSchema>;
