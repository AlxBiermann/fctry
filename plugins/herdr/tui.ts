import { FctryError, agentStateSchema } from "@fctry/core";
import { z } from "zod";
import { ACTION_WAIT_MS, AGENT_ENV } from "./client.ts";
import type { HerdrClient } from "./client.ts";
import {
  checkStart,
  cli,
  herdrVersion,
  parseJson,
  parseResult,
  run,
  unavailable,
} from "./connector.ts";

const successJsonSchema = z.object({ result: z.unknown() });

/** `workspace create`: `.result.workspace.workspace_id` and `.result.root_pane.pane_id`. */
const workspaceCreatedSchema = z.object({
  workspace: z.object({ workspace_id: z.string() }),
  root_pane: z.object({ pane_id: z.string() }),
});

/** `agent get` and `agent start`: the agent with its pane, workspace and status. */
const agentInfoSchema = z.object({
  agent: z.object({
    workspace_id: z.string(),
    pane_id: z.string(),
    agent_status: agentStateSchema.catch("unknown"),
  }),
});

/** `pane read`: the snapshot text. */
const paneReadSchema = z.object({ read: z.object({ text: z.string() }) });

const EXIT_MARK = /fctry-exit:(\d+)/g;

/** The `result` of the JSON herdr printed for `args`. */
function resultOf(stdout: string, args: readonly string[]): unknown {
  const parsed = successJsonSchema.safeParse(parseJson(stdout, "herdr", args));
  return parsed.success ? parsed.data.result : undefined;
}

/** `execFile('herdr', args)`: the `result` of herdr's JSON on stdout; a failure is `herdr_unavailable`. */
async function herdr(
  args: readonly string[],
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<unknown> {
  return resultOf(await cli("herdr", args, timeoutMs, signal), args);
}

/** The `herdr` CLI, the terminal multiplexer: agents live in panes of workspaces. */
export const tuiClient: HerdrClient = {
  version: herdrVersion,

  async agent(name, signal) {
    const args = ["agent", "get", name];
    const outcome = await run("herdr", args, undefined, signal);
    if ("failure" in outcome) {
      if (outcome.failure.kind === "agent_not_found" || outcome.failure.kind === "not_found") {
        return null;
      }
      throw unavailable(outcome.failure);
    }
    const { agent } = parseResult(
      agentInfoSchema,
      resultOf(outcome.stdout, args),
      "herdr agent get",
    );
    return { workspace: agent.workspace_id, pane: agent.pane_id, state: agent.agent_status };
  },

  /**
   * A cancelled or stale start closes the workspace it created, never another terminal of the
   * same name; one whose `agent start` failed otherwise keeps it.
   */
  async start(opts) {
    opts.signal?.throwIfAborted();
    const created = parseResult(
      workspaceCreatedSchema,
      await herdr([
        "workspace",
        "create",
        "--cwd",
        opts.cwd,
        "--label",
        opts.label,
        "--env",
        AGENT_ENV,
        "--no-focus",
      ]),
      "herdr workspace create",
    );
    const workspace = created.workspace.workspace_id;
    const pane = created.root_pane.pane_id;
    const [kind, ...args] = opts.command;
    let started = false;
    try {
      opts.signal?.throwIfAborted();
      // `agent start` waits up to 30 s for the agent to be ready for input.
      await herdr(
        [
          "agent",
          "start",
          opts.name,
          "--kind",
          kind,
          "--pane",
          pane,
          ...(args.length === 0 ? [] : ["--", ...args]),
        ],
        undefined,
        opts.signal,
      );
      started = true;
      checkStart(opts);
    } catch (error) {
      if (started || opts.signal?.aborted) await herdr(["workspace", "close", workspace]);
      throw error;
    }
    await herdr(["agent", "prompt", opts.name, opts.prompt]);
    return { workspace, pane, state: "working" };
  },

  async prompt(name, prompt) {
    await herdr(["agent", "prompt", name, prompt]);
  },

  async interrupt(name) {
    await herdr(["agent", "send-keys", name, "esc"]);
  },

  async stop(pane) {
    await herdr(["pane", "close", pane]);
  },

  async focus(agent) {
    const workspace = agent.herdrWorkspace;
    if (workspace === undefined) return null;
    await herdr(["workspace", "focus", workspace]);
    return workspace;
  },

  /**
   * A workspace at `cwd` labelled `fctry action <task id>`, `pane run <pane> "<command>; echo
   * fctry-exit:$?"`, `pane wait-output` for the exit mark, `pane read` of the last 40 lines; the
   * workspace is closed when the command exited 0 and stays open otherwise.
   */
  async runAction(opts) {
    const created = parseResult(
      workspaceCreatedSchema,
      await herdr([
        "workspace",
        "create",
        "--cwd",
        opts.cwd,
        "--label",
        `fctry action ${opts.taskId}`,
        "--no-focus",
      ]),
      "herdr workspace create",
    );
    const workspace = created.workspace.workspace_id;
    const pane = created.root_pane.pane_id;
    await herdr(["pane", "run", pane, `${opts.command}; echo fctry-exit:$?`]);
    let finished = true;
    try {
      await herdr(
        [
          "pane",
          "wait-output",
          pane,
          "--regex",
          "fctry-exit:[0-9]+",
          "--timeout",
          String(ACTION_WAIT_MS),
        ],
        ACTION_WAIT_MS + 10_000,
      );
    } catch (error) {
      if (!(error instanceof FctryError && error.code === "herdr_unavailable")) throw error;
      // The command did not finish in time: read what it printed and leave its terminal open.
      finished = false;
    }
    const read = parseResult(
      paneReadSchema,
      await herdr(["pane", "read", pane, "--source", "recent-unwrapped", "--lines", "40"]),
      "herdr pane read",
    );
    const lines = read.read.text.replace(/\n+$/, "").split("\n").slice(-40);
    const last = finished ? [...read.read.text.matchAll(EXIT_MARK)].at(-1) : undefined;
    const exitCode = last?.[1] === undefined ? null : Number(last[1]);
    if (exitCode === 0) {
      await herdr(["workspace", "close", workspace]);
      return { exitCode, lines, workspace, workspaceOpen: false };
    }
    return { exitCode, lines, workspace, workspaceOpen: true };
  },
};
