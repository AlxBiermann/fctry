import { z } from "zod";
import { checkStatusSchema, gateTriggerSchema } from "../enums.ts";
import { checkIdSchema } from "../ids.ts";
import { commandTextSchema, globSchema, positiveIntSchema, timestampSchema } from "./common.ts";

/** Where a project's gate config lives, relative to the repository's main checkout. */
export const GATE_CONFIG_PATH = ".fctry/gate.json";
export const DEFAULT_GATE_BUDGET_SECONDS = 600;
/** The id of the built-in check that runs the frozen proof criteria; always last. */
export const PROOFS_CHECK_ID = "proofs";
/** The single failed check of a run whose `gate.json` does not parse. */
export const GATE_CONFIG_CHECK_ID = "gate-config";
/** How many output lines a check keeps. */
export const CHECK_OUTPUT_LINES = 200;

/** A check of `gate.json` or of a plugin manifest's `gateChecks`. */
export const gateCheckConfigSchema = z.strictObject({
  id: checkIdSchema,
  run: commandTextSchema,
  fix: commandTextSchema.optional(),
  files: z.array(globSchema).min(1, "must name at least one glob").optional(),
});
export type GateCheckConfig = z.infer<typeof gateCheckConfigSchema>;

/** The same configuration in project settings and `<repo>/.fctry/gate.json`. */
export const gateConfigSchema = z
  .strictObject({
    schema: z.literal(1),
    budgetSeconds: positiveIntSchema.default(DEFAULT_GATE_BUDGET_SECONDS),
    checks: z.array(gateCheckConfigSchema),
  })
  .superRefine((config, ctx) => {
    const ids = config.checks.map((check) => check.id);
    ids.forEach((id, index) => {
      if (ids.indexOf(id) !== index || id === PROOFS_CHECK_ID || id === GATE_CONFIG_CHECK_ID) {
        ctx.addIssue({
          code: "custom",
          path: ["checks", index, "id"],
          message: `${id} is listed twice or is reserved`,
        });
      }
    });
  });
export type GateConfig = z.infer<typeof gateConfigSchema>;

/** One check of a run. `run` and `wait` are live states; a finished run holds only the others. */
export const gateCheckStateSchema = z.strictObject({
  /** `lint`, `<pluginId>:<id>`, `proofs` or `gate-config`. */
  id: z.string(),
  status: checkStatusSchema,
  /** Output lines (last 200) for a failed check; the runner's reason lines included. */
  lines: z.array(z.string()),
  fix: z.string().nullable(),
  /** Why a check was skipped (`no changed file matches`). */
  reason: z.string().nullable(),
  durationMs: z.number().nonnegative().nullable(),
});
export type GateCheckState = z.infer<typeof gateCheckStateSchema>;

/** A row of `gate_runs`. `green` is null and `finishedAt` null while it runs. */
export const gateRunSchema = z.strictObject({
  id: z.string(),
  taskId: z.string(),
  trigger: gateTriggerSchema,
  startedAt: timestampSchema,
  finishedAt: timestampSchema.nullable(),
  changeKey: z.string().nullable(),
  head: z.string().nullable(),
  configSha: z.string().nullable(),
  green: z.boolean().nullable(),
  checks: z.array(gateCheckStateSchema),
  /** The report text (`✔ <id>` ... `gate: GREEN`); null while running. */
  report: z.string().nullable(),
});
export type GateRun = z.infer<typeof gateRunSchema>;

/** An earlier run as a row of the Gates tab. */
export const gateRunSummarySchema = z.strictObject({
  id: z.string(),
  trigger: gateTriggerSchema,
  startedAt: timestampSchema,
  finishedAt: timestampSchema.nullable(),
  green: z.boolean().nullable(),
  failed: z.array(z.string()),
});
export type GateRunSummary = z.infer<typeof gateRunSummarySchema>;

/** `gate.get`: the selected run (latest by default; null when none ran) and every run, newest first. */
export const gateViewSchema = z.strictObject({
  run: gateRunSchema.nullable(),
  history: z.array(gateRunSummarySchema),
});
export type GateView = z.infer<typeof gateViewSchema>;

export const gateScopeSchema = z.enum(["repo", "user"]);

/** `gate.config`: the effective gate. Only a repository gate has a file path. */
export const gateConfigViewSchema = z.strictObject({
  scope: gateScopeSchema,
  path: z.string().nullable(),
  exists: z.boolean(),
  config: gateConfigSchema.nullable(),
  /** Parse errors as `<dotted.path>: <message>` lines; empty when valid or missing. */
  problems: z.array(z.string()),
});
export type GateConfigView = z.infer<typeof gateConfigViewSchema>;

/** The env keys a gate check never sees, besides every key matching `SCRUBBED_ENV_PATTERN`. */
export const SCRUBBED_ENV_KEYS = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "NPM_TOKEN",
  "SSH_AUTH_SOCK",
] as const;
export const SCRUBBED_ENV_PATTERN = /_(TOKEN|SECRET|PASSWORD)$/;
/** The env every gate check and command proof gets on top of the scrubbed environment. */
export const GATE_ENV: Readonly<Record<string, string>> = {
  NO_COLOR: "1",
  FORCE_COLOR: "0",
  CI: "1",
  FCTRY_GATE: "1",
};
