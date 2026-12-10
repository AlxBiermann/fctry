import { z } from "zod";
import { criterionIdSchema } from "../ids.ts";
import { timestampSchema } from "./common.ts";

/** Required sections of a spec, in this order. */
export const SPEC_REQUIRED_SECTIONS = ["Goal", "Scope", "Proof criteria"] as const;
/** Optional sections after the required ones. */
export const SPEC_OPTIONAL_SECTIONS = ["Decisions", "Glossary"] as const;

/**
 * One line of `## Proof criteria`:
 * `- **P<n>** <claim>: \`<command>\` exits <code>` [` and its output matches \`<regex>\``], or
 * `- **P<n>** (screenshot) <claim>` / `- **P<n>** (video) <claim>`.
 */
export const proofCriterionSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({
      id: criterionIdSchema,
      kind: z.literal("command"),
      claim: z.string(),
      command: z.string(),
      expectExit: z.int(),
      /** The regex the ANSI-stripped transcript must match (flag `m`); null when none. */
      expectOutput: z.string().nullable(),
    }),
    z.strictObject({ id: criterionIdSchema, kind: z.literal("screenshot"), claim: z.string() }),
    z.strictObject({ id: criterionIdSchema, kind: z.literal("video"), claim: z.string() }),
  ],
  { error: "must be one of command, screenshot, video" },
);
export type ProofCriterion = z.infer<typeof proofCriterionSchema>;

/** A spec `parseSpec` accepted. */
export const parsedSpecSchema = z.strictObject({
  goal: z.string(),
  scope: z.string(),
  /** The path globs named in `## Scope` (the Ready card's scope glob count). */
  scopeGlobs: z.array(z.string()),
  criteria: z.array(proofCriterionSchema),
  decisions: z.string().nullable(),
  glossary: z.string().nullable(),
  /** The body of `## Proof criteria` with LF endings, trimmed: what `spec.freeze` hashes. */
  criteriaSection: z.string(),
});
export type ParsedSpec = z.infer<typeof parsedSpecSchema>;

/** What `parseSpec` returns: the spec, or one problem per line such as `Proof criteria line 3: <text>`. */
export type SpecParseResult = { ok: true; spec: ParsedSpec } | { ok: false; problems: string[] };

/** The spec of a task as `spec.get`, `spec.set` and `spec.freeze` return it. */
export const specViewSchema = z.strictObject({
  taskId: z.string(),
  markdown: z.string().nullable(),
  /** The sha256 of `markdown`; null without a spec. `spec.set` takes it back as `baseHash`. */
  hash: z.string().nullable(),
  /** `spec.valid`: a non-empty Goal and at least one criterion. */
  valid: z.boolean(),
  problems: z.array(z.string()),
  spec: parsedSpecSchema.nullable(),
  frozenHash: z.string().nullable(),
  frozenAt: timestampSchema.nullable(),
});
export type SpecView = z.infer<typeof specViewSchema>;
