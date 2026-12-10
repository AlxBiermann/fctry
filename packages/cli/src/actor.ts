import { HUMAN_STEP_REASON } from "@fctry/core";
import type { ErrorBody } from "@fctry/core";
import type { Io } from "./io.ts";

/**
 * Environment variables that mark a command run by a coding agent: set to anything but blank,
 * each makes the CLI call as `agent`. None can make it call as a human.
 */
export const AGENT_MARKERS: readonly { name: string; verified: string }[] = [
  {
    name: "FCTRY_ACTOR",
    verified: "fctry: set for agents launched through herdr; documented for others",
  },
  {
    name: "CLAUDECODE",
    verified:
      "Claude Code docs, env-vars: set to 1 in its Bash tool, hooks and IDE terminals (code.claude.com/docs/en/env-vars)",
  },
  {
    name: "CODEX_THREAD_ID",
    verified:
      "Codex source, codex-rs/core/src/exec_env.rs: injected into every shell command, even with include_only",
  },
  {
    name: "GEMINI_CLI",
    verified: "Gemini CLI docs, tools/shell.md: run_shell_command sets GEMINI_CLI=1",
  },
  {
    name: "CURSOR_AGENT",
    verified: "Cursor docs, agent/tools/terminal: set in the agent's terminal commands",
  },
  {
    name: "OPENCODE",
    verified:
      "OpenCode: shell-tool commands get OPENCODE=1 and AGENT=1 (anomalyco/opencode#34065, PR #51975)",
  },
  { name: "OMPCODE", verified: "omp: set to 1 in the shell of its bash tool (observed)" },
  {
    name: "AGENT",
    verified: "omp and OpenCode set AGENT=1 in their tool shells (observed, #34065)",
  },
  {
    name: "AI_AGENT",
    verified: "the cross-agent AI_AGENT convention (vercel/vercel packages/detect-agent), OpenCode",
  },
];

/** Who runs this `fctry`, and why it is not a person when it is not. */
export interface CliActor {
  actor: "cli" | "agent";
  /** Why the call is an agent's: the marker set, or the missing terminal; null for `cli`. */
  why: string | null;
}

/**
 * `cli` (a human) only when standard input is a terminal and no agent marker is set; `agent`
 * otherwise. A visibility rule for cooperating agents and accidental calls, not a security
 * boundary: a process of the same user can always send what it likes.
 */
export function cliActor(io: Pick<Io, "env" | "stdin">): CliActor {
  const marker = AGENT_MARKERS.find(({ name }) => (io.env[name] ?? "").trim() !== "");
  if (marker !== undefined) return { actor: "agent", why: `${marker.name} is set` };
  if (io.stdin.isTTY !== true) return { actor: "agent", why: "standard input is not a terminal" };
  return { actor: "cli", why: null };
}

/**
 * The lines the CLI adds when the daemon refuses an agent's call as a human's decision: a
 * human-only command or a step guarded by `actor.human`. `review.submit` refuses a worker
 * session as `forbidden_actor` too; that is no human's decision.
 */
export function humanDecisionNote(name: string, error: ErrorBody, why: string): string | null {
  const human =
    (error.code === "forbidden_actor" && name !== "review.submit") ||
    (error.code === "guard_failed" && (error.reasons ?? []).includes(HUMAN_STEP_REASON));
  if (!human) return null;
  return [
    `This is a human's decision. fctry ran this command as an agent (${why}).`,
    "A person takes it by running the same command in their own terminal, or on the task's page in the web UI. An agent reports this and stops.",
  ].join("\n");
}
