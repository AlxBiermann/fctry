import type { AgentState, Config, TaskAgent } from "@fctry/core";
import { appClient } from "./app.ts";
import type { ClientVersion } from "./connector.ts";
import { tuiClient } from "./tui.ts";

/** How long a plugin action may run before its terminal is left open. */
export const ACTION_WAIT_MS = 120_000;

/**
 * Set in the environment of an agent fctry launches through herdr (`workspace create --env`): a
 * `fctry` call the agent makes counts as an agent's, even in a terminal. herdr-app's `hc run` has
 * no environment option; there the harness's own markers apply (see the CLI's agent markers).
 */
export const AGENT_ENV = "FCTRY_ACTOR=agent";

/** A live agent as a client knows it: what `herdrWorkspace` and `herdrPane` hold, and its state. */
export interface LiveAgent {
  workspace: string;
  pane: string;
  state: AgentState;
}

export interface AgentStart {
  /** `fctry-b14-w`. */
  name: string;
  /** The agent's program and arguments: `["claude"]`, `["codex", "--model", "o3"]`. */
  command: readonly [string, ...string[]];
  cwd: string;
  taskId: string;
  /** `<task id> <task title>`, for a client that labels its workspaces. */
  label: string;
  /** The agent's first message. */
  prompt: string;
  /** Cancels the start: no prompt is sent after it aborts, and a terminal it made is removed. */
  signal?: AbortSignal;
  /** Throws when the start went stale; checked right before the first prompt. */
  beforePrompt?: () => void;
}

export interface ActionRun {
  cwd: string;
  taskId: string;
  /** The rendered, shell-quoted `run` of the action. */
  command: string;
}

export interface HerdrActionResult {
  /** null when the command did not finish in time. */
  exitCode: number | null;
  /** The last 40 lines the command printed. */
  lines: string[];
  workspace: string;
  /** true when the terminal of the command was left open in herdr. */
  workspaceOpen: boolean;
}

/** What fctry asks of herdr, answered by the `herdr` CLI or by herdr-app with `hc`. */
export interface HerdrClient {
  version: () => Promise<ClientVersion>;
  /** The live agent `name`, or null when the client does not know it or it has ended. */
  agent: (name: string, signal?: AbortSignal) => Promise<LiveAgent | null>;
  /**
   * Starts an agent without focusing it and gives it its prompt. A cancelled or stale start
   * rejects and removes only the terminal it made.
   */
  start: (opts: AgentStart) => Promise<LiveAgent>;
  /** Sends a prompt to the live agent `name`. */
  prompt: (name: string, prompt: string) => Promise<void>;
  /** Target the recorded pane, never the task's whole workspace. */
  interrupt: (name: string, pane: string) => Promise<void>;
  stop: (pane: string) => Promise<void>;
  /** Shows a task's agent; its workspace, or null when the agent holds nothing to focus. */
  focus: (agent: TaskAgent) => Promise<string | null>;
  /** Runs a plugin action in a terminal of its own and waits up to {@link ACTION_WAIT_MS}. */
  runAction: (opts: ActionRun) => Promise<HerdrActionResult>;
}

/** The client `config.json` selects with `herdr.client`. */
export function clientFor(config: Config): HerdrClient {
  return config.herdr.client === "herdr-app" ? appClient : tuiClient;
}
