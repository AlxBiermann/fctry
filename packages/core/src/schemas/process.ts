import { z } from "zod";
import {
  detailTabSchema,
  sessionRoleSchema,
  stageDriverSchema,
  worktreeModeSchema,
} from "../enums.ts";
import { idPrefixSchema, kindSchema, pluginRefSchema, slugSchema } from "../ids.ts";
import { nonBlankSchema, nonNegativeIntSchema } from "./common.ts";

/** A built-in guard (`spec.valid`) or a plugin guard (`<pluginId>:<id>`). */
export const BUILTIN_GUARDS = [
  "spec.valid",
  "spec.frozen",
  "worktree.present",
  "gate.green",
  "proofs.complete",
  "review.submitted",
  "review.approved",
  "feedback.open",
  "feedback.none",
  "pr.open",
  "pr.merged",
  "actor.human",
  "correction.ruled",
] as const;
export type BuiltinGuard = (typeof BUILTIN_GUARDS)[number];
export const guardIdSchema = z
  .string()
  .regex(
    /^([a-z]+\.[a-z]+|[a-z][a-z0-9]*(-[a-z0-9]+)*:[a-z0-9]+(-[a-z0-9]+)*)$/,
    "expected a built-in guard like spec.frozen or a plugin guard <pluginId>:<id>",
  );

/** A stage's card: a built-in template (`CARD_TEMPLATES`) or a card a plugin names in `cards`. */
export const cardNameSchema = slugSchema;

export const stageSchema = z
  .strictObject({
    id: slugSchema,
    title: nonBlankSchema,
    card: cardNameSchema,
    /** The skill an agent follows in this stage, `<pluginId>/<skillName>`; null for none. */
    skill: pluginRefSchema.nullable(),
    driver: stageDriverSchema.optional(),
    role: sessionRoleSchema.optional(),
    terminal: z.boolean().optional(),
  })
  .refine((stage) => stage.terminal === true || stage.driver !== undefined, {
    error: "a stage that is not terminal needs a driver",
    path: ["driver"],
  });
export type Stage = z.infer<typeof stageSchema>;

export const transitionSchema = z.strictObject({
  from: slugSchema,
  to: slugSchema,
  guards: z.array(guardIdSchema),
});
export type Transition = z.infer<typeof transitionSchema>;

export const processLimitsSchema = z.strictObject({
  maxFixRounds: nonNegativeIntSchema,
  maxRedRounds: nonNegativeIntSchema,
});
export type ProcessLimits = z.infer<typeof processLimitsSchema>;

/** A process file (`processes/<id>.json` of a plugin). */
export const processSchema = z
  .strictObject({
    schema: z.literal(1),
    id: slugSchema,
    kind: kindSchema,
    title: nonBlankSchema,
    idPrefix: idPrefixSchema,
    worktree: worktreeModeSchema,
    limits: processLimitsSchema,
    detailTabs: z.array(detailTabSchema),
    stages: z.array(stageSchema).min(1, "needs at least one stage"),
    transitions: z.array(transitionSchema),
  })
  .superRefine((process, ctx) => {
    const ids = process.stages.map((stage) => stage.id);
    ids.forEach((id, index) => {
      if (ids.indexOf(id) !== index) {
        ctx.addIssue({
          code: "custom",
          path: ["stages", index, "id"],
          message: `${id} is listed twice`,
        });
      }
    });
    process.transitions.forEach((transition, index) => {
      for (const key of ["from", "to"] as const) {
        if (!ids.includes(transition[key])) {
          ctx.addIssue({
            code: "custom",
            path: ["transitions", index, key],
            message: `${transition[key]} is not a stage of this process`,
          });
        }
      }
    });
  });
export type Process = z.infer<typeof processSchema>;

/** A process stage inserted by a plugin patch after stage `after`. */
export const insertStageSchema = z.strictObject({
  after: slugSchema,
  stage: stageSchema,
  /** Guards of the transition from the new stage to the original target. */
  guards: z.array(guardIdSchema),
});
export type InsertStage = z.infer<typeof insertStageSchema>;

/** A plugin's change to another plugin's process (`patches` of a manifest). */
export const processPatchSchema = z.strictObject({
  process: pluginRefSchema,
  stageSkills: z.record(slugSchema, pluginRefSchema.nullable()).optional(),
  limits: processLimitsSchema.partial().optional(),
  insertStages: z.array(insertStageSchema).optional(),
});
export type ProcessPatch = z.infer<typeof processPatchSchema>;

/** A process as the registry holds it: its address and where it applies. */
export const processInfoSchema = z.strictObject({
  /** `<pluginId>/<id>`, for example `core/build`. */
  ref: pluginRefSchema,
  pluginId: z.string(),
  /** The project of a project plugin's process; null when it applies everywhere. */
  projectId: z.string().nullable(),
  process: processSchema,
});
export type ProcessInfo = z.infer<typeof processInfoSchema>;
