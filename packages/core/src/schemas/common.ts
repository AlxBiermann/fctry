import { z } from "zod";
import { splitCommandLine } from "../command-line.ts";

/** An ISO 8601 UTC timestamp, as the store writes them (`2026-12-09T17:00:00.000Z`). */
export const timestampSchema = z.iso.datetime({ error: "must be an ISO 8601 UTC timestamp" });

/** A string with a non-whitespace character; the value itself stays as written. */
export const nonBlankSchema = z.string().regex(/\S/, "must not be blank");

/** Non-blank text without a NUL byte, which no shell command can carry. */
export const commandTextSchema = nonBlankSchema.regex(/^[^\0]*$/, "must not contain a NUL byte");

/**
 * The command line that starts an agent: the program, then its arguments, quoted as in a shell
 * (`claude`, `codex --model o3`).
 */
export const harnessSchema = commandTextSchema.refine(
  (line) => (splitCommandLine(line)?.[0] ?? "") !== "",
  "must be a program and its arguments; close every quote",
);

/** A path glob: only `*`, `?` and `**` are supported. */
export const globSchema = z
  .string()
  .min(1, "must not be empty")
  .regex(
    /^[^{}[\]!]*$/,
    "unsupported glob syntax ({, }, [, ] or !); only *, ? and ** are supported",
  );

export const positiveIntSchema = z.int().positive("must be a positive integer");
export const nonNegativeIntSchema = z.int().nonnegative("must not be negative");

/** A sha256 digest as lower-case hex. */
export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, "expected a sha256 hex digest");

/** A ratio from 0 to 1; null when its denominator is under 5 (`not measured`). */
export const ratioSchema = z.number().min(0).max(1).nullable();

/** Any JSON object. */
export const jsonObjectSchema = z.record(z.string(), z.unknown());
