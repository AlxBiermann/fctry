import { execFile } from "node:child_process";
import { FctryError, zodIssueLines } from "@fctry/core";
import type { Config } from "@fctry/core";
import { z } from "zod";
import { readConfig } from "../tasks/config.ts";

/** Message when the `herdr` binary cannot be started. */
export const HERDR_NOT_FOUND = "herdr was not found on PATH";
/** Message when a herdr command runs while the Settings toggle is off. */
export const HERDR_DISABLED = "herdr is not enabled. Turn it on in Settings.";

const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * The error JSON of the CLIs: herdr `{error: {code, message}}`, hc `{error: {kind, message}}`,
 * herdr-app `{error: "..."}`.
 */
const errorJsonSchema = z.object({
  error: z.union([
    z.string().min(1),
    z.object({
      message: z.string().min(1),
      kind: z.string().optional(),
      code: z.string().optional(),
    }),
  ]),
});

/** Why a CLI call failed. */
export interface CliFailure {
  /** The binary is not on PATH. */
  missing: boolean;
  /** hc's error kind (`not_found`, `name_taken`); null when the CLI named none. */
  kind: string | null;
  message: string;
}

/** `herdr workspace create`, `hc run`: the binary and its subcommand, without options. */
function callName(bin: string, args: readonly string[]): string {
  const first = args.findIndex((arg) => arg.startsWith("-"));
  return [bin, ...args.slice(0, first === -1 ? 2 : Math.min(first, 2))].join(" ");
}

function failureOf(output: string): Pick<CliFailure, "kind" | "message"> | null {
  const text = output.trim();
  if (text === "") return null;
  try {
    const parsed = errorJsonSchema.safeParse(JSON.parse(text));
    if (parsed.success) {
      const { error } = parsed.data;
      return typeof error === "string"
        ? { kind: null, message: error }
        : { kind: error.kind ?? error.code ?? null, message: error.message };
    }
  } catch {
    // Not JSON: the raw text is the message.
  }
  return { kind: null, message: text };
}

/** `execFile(bin, args)`: its stdout, or why it failed. */
export function run(
  bin: string,
  args: readonly string[],
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<{ stdout: string } | { failure: CliFailure }> {
  const { promise, resolve } = Promise.withResolvers<
    { stdout: string } | { failure: CliFailure }
  >();
  execFile(
    bin,
    args,
    { timeout: timeoutMs, signal, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    (error, stdout, stderr) => {
      if (error === null) {
        resolve({ stdout });
        return;
      }
      if (error.code === "ENOENT") {
        resolve({
          failure: { missing: true, kind: null, message: `${bin} was not found on PATH` },
        });
        return;
      }
      const what = callName(bin, args);
      resolve({
        failure: {
          missing: false,
          ...(failureOf(stderr) ??
            failureOf(stdout) ?? {
              kind: null,
              message:
                error.killed === true
                  ? `${what} timed out`
                  : `${what} exited ${String(error.code)}`,
            }),
        },
      });
    },
  );
  return promise;
}

/** A failed CLI call as `herdr_unavailable` with the CLI's message. */
export function unavailable(failure: CliFailure): FctryError {
  return new FctryError("herdr_unavailable", failure.message);
}

/** The stdout of a CLI call; a failure is `herdr_unavailable`, an abort of `signal` its reason. */
export async function cli(
  bin: string,
  args: readonly string[],
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<string> {
  const outcome = await run(bin, args, timeoutMs, signal);
  signal?.throwIfAborted();
  if ("failure" in outcome) throw unavailable(outcome.failure);
  return outcome.stdout;
}

/** The stdout of a CLI call as JSON; anything else is `herdr_unavailable`. */
export function parseJson(stdout: string, bin: string, args: readonly string[]): unknown {
  try {
    return JSON.parse(stdout) as unknown;
  } catch {
    throw new FctryError("herdr_unavailable", `${callName(bin, args)} did not answer with JSON`);
  }
}

/** The JSON a CLI call prints on stdout; a failure is `herdr_unavailable`. */
export async function cliJson(
  bin: string,
  args: readonly string[],
  timeoutMs?: number,
): Promise<unknown> {
  return parseJson(await cli(bin, args, timeoutMs), bin, args);
}

/**
 * Throws once the start was cancelled (`signal`) or went stale (`beforePrompt`). Called right
 * before an agent gets its first prompt.
 */
export function checkStart(opts: { signal?: AbortSignal; beforePrompt?: () => void }): void {
  opts.signal?.throwIfAborted();
  opts.beforePrompt?.();
}

/** Parses a CLI answer; an unexpected shape is `herdr_unavailable`. `what` names the call: `hc get`. */
export function parseResult<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new FctryError(
      "herdr_unavailable",
      `${what} answered in an unexpected shape`,
      zodIssueLines(parsed.error),
    );
  }
  return parsed.data;
}

/** Whether a client's binaries are on PATH, and their version line. */
export interface ClientVersion {
  available: boolean;
  version: string | null;
}

/** `<bin> --version`: its line (possibly empty), or null when the binary does not run. */
function versionLine(bin: string): Promise<string | null> {
  const { promise, resolve } = Promise.withResolvers<string | null>();
  execFile(bin, ["--version"], { timeout: 5000, encoding: "utf8" }, (error, stdout) => {
    resolve(error === null ? stdout.trim() : null);
  });
  return promise;
}

/** `herdr --version`: whether herdr is on PATH, and its version line. */
export async function herdrVersion(): Promise<ClientVersion> {
  const line = await versionLine("herdr");
  return { available: line !== null, version: line === null || line === "" ? null : line };
}

/**
 * `herdr-app --version` and `hc --version`: fctry needs both, `hc` to run agents and `herdr-app`
 * to focus them. The version reads `herdr-app 0.1.20 with hc 0.1.23`.
 */
export async function herdrAppVersion(): Promise<ClientVersion> {
  const [app, core] = await Promise.all([versionLine("herdr-app"), versionLine("hc")]);
  if (app === null || core === null) return { available: false, version: null };
  return { available: true, version: `${app || "herdr-app"} with ${core || "hc"}` };
}

/** The config, refused with `herdr_unavailable` while herdr is not enabled. */
export async function requireEnabled(home: string): Promise<Config> {
  const config = await readConfig(home);
  if (!config.herdr.enabled) throw new FctryError("herdr_unavailable", HERDR_DISABLED);
  return config;
}
