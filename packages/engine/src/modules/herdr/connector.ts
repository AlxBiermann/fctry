import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { FctryError, agentStateSchema, configSchema, zodIssueLines } from "@fctry/core";
import type { Config } from "@fctry/core";
import { z } from "zod";

/** Message when the `herdr` binary cannot be started. */
export const HERDR_NOT_FOUND = "herdr was not found on PATH";
/** Message when a herdr command runs while the Settings toggle is off. */
export const HERDR_DISABLED = "herdr is not enabled. Turn it on in Settings.";

const DEFAULT_TIMEOUT_MS = 60_000;

const errorJsonSchema = z.object({ error: z.object({ message: z.string().min(1) }) });
const successJsonSchema = z.object({ result: z.unknown() });

/** `workspace create`: `.result.workspace.workspace_id` and `.result.root_pane.pane_id`. */
export const workspaceCreatedSchema = z.object({
  workspace: z.object({ workspace_id: z.string() }),
  root_pane: z.object({ pane_id: z.string() }),
});

/** `agent get` and `agent start`: the agent with its pane, workspace and status. */
export const agentInfoSchema = z.object({
  agent: z.object({
    workspace_id: z.string(),
    pane_id: z.string(),
    agent_status: agentStateSchema.catch("unknown"),
  }),
});

/** `pane read`: the snapshot text. */
export const paneReadSchema = z.object({ read: z.object({ text: z.string() }) });

/** Parses a herdr result; an unexpected shape is `herdr_unavailable`. */
export function parseResult<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new FctryError(
      "herdr_unavailable",
      `herdr ${what} answered in an unexpected shape`,
      zodIssueLines(parsed.error),
    );
  }
  return parsed.data;
}

function failure(args: readonly string[], stderr: string, killed: boolean, code: unknown): string {
  const text = stderr.trim();
  try {
    const parsed = errorJsonSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data.error.message;
  } catch {
    // Not JSON: fall back to the raw text.
  }
  if (text !== "") return text;
  const what = `herdr ${args.slice(0, 2).join(" ")}`;
  return killed ? `${what} timed out` : `${what} exited ${String(code)}`;
}

/**
 * `execFile('herdr', args)`: the `result` of herdr's JSON on stdout. A failure is
 * `herdr_unavailable` with herdr's error message; a missing binary with `herdr was not found on PATH`.
 */
export function herdr(args: readonly string[], timeoutMs = DEFAULT_TIMEOUT_MS): Promise<unknown> {
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  execFile(
    "herdr",
    args,
    { timeout: timeoutMs, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    (error, stdout, stderr) => {
      if (error !== null) {
        const message =
          error.code === "ENOENT"
            ? HERDR_NOT_FOUND
            : failure(args, stderr, error.killed === true, error.code);
        reject(new FctryError("herdr_unavailable", message));
        return;
      }
      try {
        const parsed = successJsonSchema.safeParse(JSON.parse(stdout));
        resolve(parsed.success ? parsed.data.result : undefined);
      } catch {
        reject(
          new FctryError(
            "herdr_unavailable",
            `herdr ${args.slice(0, 2).join(" ")} did not answer with JSON`,
          ),
        );
      }
    },
  );
  return promise;
}

/** `herdr --version`: whether herdr is on PATH, and its version line. */
export function herdrVersion(): Promise<{ available: boolean; version: string | null }> {
  const { promise, resolve } = Promise.withResolvers<{
    available: boolean;
    version: string | null;
  }>();
  execFile("herdr", ["--version"], { timeout: 5000, encoding: "utf8" }, (error, stdout) => {
    if (error === null) resolve({ available: true, version: stdout.trim() || null });
    else resolve({ available: false, version: null });
  });
  return promise;
}

/** `<home>/config.json` with its defaults; a missing file is all defaults. */
export async function readConfig(home: string): Promise<Config> {
  const file = join(home, "config.json");
  let raw: unknown = {};
  try {
    raw = JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      throw new FctryError("conflict", `${file} is not valid JSON. Fix or delete it.`);
    }
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    throw new FctryError(
      "conflict",
      `${file} is not valid. Fix or delete it.`,
      zodIssueLines(parsed.error),
    );
  }
  return parsed.data;
}

/** The config, refused with `herdr_unavailable` while herdr is not enabled. */
export async function requireEnabled(home: string): Promise<Config> {
  const config = await readConfig(home);
  if (!config.herdr.enabled) throw new FctryError("herdr_unavailable", HERDR_DISABLED);
  return config;
}
