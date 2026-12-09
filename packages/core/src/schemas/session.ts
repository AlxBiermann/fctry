import { z } from "zod";
import { sessionEndReasonSchema, sessionRoleSchema } from "../enums.ts";
import { nonBlankSchema, timestampSchema } from "./common.ts";

/** A row of `sessions`: one agent working one role on one task. */
export const sessionSchema = z.strictObject({
  id: z.string(),
  taskId: z.string(),
  role: sessionRoleSchema,
  agentLabel: z.string().nullable(),
  harness: z.string().nullable(),
  cwd: z.string().nullable(),
  startedAt: timestampSchema,
  endedAt: timestampSchema.nullable(),
  endReason: sessionEndReasonSchema.nullable(),
});
export type Session = z.infer<typeof sessionSchema>;

/** What a pausing agent leaves for the next one. */
export const handoverBodySchema = z.strictObject({
  summary: nonBlankSchema,
  done: z.array(z.string()),
  next: z.array(z.string()),
  openQuestions: z.array(z.string()),
  files: z.array(z.string()),
});
export type HandoverBody = z.infer<typeof handoverBodySchema>;

/** The worktree as it was at the pause. */
export const gitSnapshotSchema = z.strictObject({
  branch: z.string().nullable(),
  head: z.string(),
  dirty: z.boolean(),
});
export type GitSnapshot = z.infer<typeof gitSnapshotSchema>;

/** A row of `handovers`. */
export const handoverSchema = z.strictObject({
  id: z.string(),
  taskId: z.string(),
  sessionId: z.string().nullable(),
  /** The agent label of the pausing session, else the actor. */
  by: z.string(),
  createdAt: timestampSchema,
  body: handoverBodySchema,
  /** null when the task has no worktree. */
  git: gitSnapshotSchema.nullable(),
  consumedAt: timestampSchema.nullable(),
});
export type Handover = z.infer<typeof handoverSchema>;
