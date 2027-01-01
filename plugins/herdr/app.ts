import { agentStateSchema, herdrSpaceId } from "@fctry/core";
import type { AgentState } from "@fctry/core";
import { z } from "zod";
import { ACTION_WAIT_MS } from "./client.ts";
import type { HerdrClient } from "./client.ts";
import {
  checkStart,
  cli,
  cliJson,
  herdrAppVersion,
  parseJson,
  parseResult,
  run,
  unavailable,
} from "./connector.ts";

/** A terminal carrying this label shows up in that space of the herdr-app window. */
const SPACE_LABEL = "herdr.space";

/** `hc run --bg`: the address of the new terminal (`t7`). */
const startedSchema = z.object({ address: z.string() });

/** `hc get`: `state` is `live` or `finished`; `status` is what the program reported, if anything. */
const terminalSchema = z.object({
  address: z.string(),
  state: z.string(),
  labels: z.record(z.string(), z.string()).catch({}),
  status: z.object({ state: z.string() }).nullable().catch(null),
});

/** `hc wait`: `ended` is false when the wait checked in before the program exited. */
const waitedSchema = z.object({
  ended: z.boolean(),
  exit_code: z.number().nullable(),
  signal: z.number().nullable().catch(null),
});

/**
 * herdr-core stores only what a program reports through OSC 7501 and guesses nothing: a program
 * that reports nothing is `unknown`. `error` waits for a person like `blocked` does.
 */
function agentState(status: string | null): AgentState {
  return status === "error" ? "blocked" : agentStateSchema.catch("unknown").parse(status);
}

/**
 * `hc run --bg` in the task's space. `--no-parent`: a daemon started inside an hc terminal must
 * not take its agents down with it.
 */
async function runInSpace(
  taskId: string,
  cwd: string,
  options: readonly string[],
  argv: readonly string[],
) {
  const space = herdrSpaceId(taskId);
  const started = parseResult(
    startedSchema,
    await cliJson("hc", [
      "run",
      "--json",
      "--bg",
      "--no-parent",
      ...options,
      "--cwd",
      cwd,
      "--label",
      `${SPACE_LABEL}=${space}`,
      "--",
      ...argv,
    ]),
    "hc run",
  );
  return { space, terminal: started.address };
}

/**
 * herdr-app, the desktop app: its runtime herdr-core (`hc`) runs the terminals and keeps them
 * alive without a window; `herdr-app` only changes what the window shows.
 */
export const appClient: HerdrClient = {
  version: herdrAppVersion,

  async agent(name, signal) {
    const args = ["get", "--json", name];
    const outcome = await run("hc", args, undefined, signal);
    if ("failure" in outcome) {
      if (outcome.failure.kind === "not_found") return null;
      throw unavailable(outcome.failure);
    }
    const terminal = parseResult(terminalSchema, parseJson(outcome.stdout, "hc", args), "hc get");
    if (terminal.state !== "live") return null;
    return {
      workspace: terminal.labels[SPACE_LABEL] ?? terminal.address,
      pane: terminal.address,
      state: agentState(terminal.status?.state ?? null),
    };
  },

  /**
   * The prompt is the agent's first argument: a send to a booting agent can be dropped. So the
   * start is checked before `hc run`, and a start cancelled while it ran kills the new terminal.
   */
  async start(opts) {
    checkStart(opts);
    const { space, terminal } = await runInSpace(
      opts.taskId,
      opts.cwd,
      ["--name", opts.name],
      [...opts.command, opts.prompt],
    );
    if (opts.signal?.aborted) {
      await cli("hc", ["kill", "--json", terminal]);
      opts.signal.throwIfAborted();
    }
    return { workspace: space, pane: terminal, state: "unknown" };
  },

  async prompt(name, prompt) {
    await cli("hc", ["send", "--json", "--", name, prompt]);
  },

  async interrupt(_name, pane) {
    await cli("hc", ["interrupt", "--json", pane]);
  },

  async stop(pane) {
    await cli("hc", ["kill", "--json", pane]);
  },

  async focus(agent) {
    const { herdrWorkspace: workspace, herdrPane: terminal } = agent;
    if (workspace === undefined || terminal === undefined) return null;
    await cli("herdr-app", ["do", "agent.focus", "--terminal", terminal]);
    return workspace;
  },

  /**
   * The command as a terminal in the task's space, `hc wait` for its exit, `hc read` of its
   * screen. A finished terminal is removed (its pane closed with the program); one still
   * running after the wait stays open.
   */
  async runAction(opts) {
    const { space, terminal } = await runInSpace(opts.taskId, opts.cwd, [], [opts.command]);
    const waited = parseResult(
      waitedSchema,
      await cliJson(
        "hc",
        ["wait", "--json", "--timeout", String(ACTION_WAIT_MS / 1000), terminal],
        ACTION_WAIT_MS + 10_000,
      ),
      "hc wait",
    );
    const text = (await cli("hc", ["read", terminal])).trimEnd();
    const lines = text === "" ? [] : text.split("\n").slice(-40);
    if (!waited.ended) return { exitCode: null, lines, workspace: space, workspaceOpen: true };
    await cli("hc", ["rm", "--json", terminal]);
    return {
      // A program a signal ended has no exit code: the shell's 128 + signal.
      exitCode: waited.exit_code ?? (waited.signal === null ? null : 128 + waited.signal),
      lines,
      workspace: space,
      workspaceOpen: false,
    };
  },
};
