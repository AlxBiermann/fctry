import type { SessionRole, AgentState } from "./enums.ts";
import type {
  AgentPermission,
  AgentRuntimeId,
  RuntimeCapabilities,
  T3Run,
} from "./schemas/agent-run.ts";

export interface RuntimeStart {
  command: readonly [string, ...string[]];
  cwd: string;
  home: string;
  taskId: string;
  name: string;
  label: string;
  /** First turn. A runtime returns once it has submitted it, not when it finishes. */
  prompt: string;
  /** Only supplied on an explicit resume of the same provider in the same directory. */
  sessionId?: string;
  /** Revalidate after initialization, immediately before submitting the first turn. */
  beforePrompt?: () => void;
  /** A provider may need a permission answer before it can acknowledge the first prompt. */
  onResponder?: (respond: NonNullable<AgentHandle["respond"]>) => void;
  /** Recheck task ownership before dispatching a locally queued turn. */
  canFollowUp?: () => boolean;
  signal: AbortSignal;
}

export type RuntimeEvent =
  | { type: "log"; kind: "message" | "tool" | "error" | "status"; text: string }
  | { type: "state"; state: "working" | "idle" | "blocked" | "unknown" }
  | { type: "t3"; value: T3Run }
  | { type: "model"; model?: string | undefined; effort?: string | undefined }
  | { type: "permission"; permission: AgentPermission }
  | { type: "resolved"; requestId: string }
  | { type: "exit"; error: string | null };

export type Emit = (event: RuntimeEvent) => void;

/** A handle belongs to exactly one runtime run. No provider decides task progress. */
export interface AgentHandle {
  sessionId: string | null;
  capabilities: RuntimeCapabilities;
  prompt(message: string): Promise<void>;
  interrupt(): Promise<void>;
  stop(): Promise<void>;
  steer?(message: string): Promise<void>;
  followUp?(message: string): Promise<void>;
  respond?(requestId: string, optionId: string): Promise<void>;
  answer?(requestId: string, answers: Record<string, string | string[]>): Promise<void>;
  /** Release the connection when the daemon shuts down, leaving the remote turn running. */
  disconnect?(): Promise<void>;
  terminal?: { workspace: string; pane: string; state: AgentState };
}

export interface AgentRuntime {
  readonly id: AgentRuntimeId;
  start(input: RuntimeStart, emit: Emit): Promise<AgentHandle>;
}

/** Only the selected role's validated, non-secret options. Plugin settings are separate. */
export interface PluginAgentContext {
  taskId: string;
  projectId: string;
  repoPath: string;
  role: SessionRole;
  stage: string;
  options: Readonly<Record<string, string>>;
}

export interface PluginAgentStart extends RuntimeStart, PluginAgentContext {
  runId: string;
  /** Invocation of this fctry installation, as executable and arguments. */
  cli: readonly string[];
  /** A discovered terminal, reserved for the shipped terminal provider. */
  terminal?: NonNullable<AgentHandle["terminal"]>;
}

/** Implements the managed conversation. The host owns the task, run id, limits and approvals. */
export interface PluginAgentProvider {
  start(input: PluginAgentStart, emit: Emit): Promise<AgentHandle>;
}

/** A preset for a standard protocol. The host handles spawn, permissions, sessions and teardown. */
export interface PluginAgentAdapter {
  configure(input: PluginAgentContext): {
    kind: "acp" | "pi";
    command: readonly [string, ...string[]];
  };
}

export type AgentRegistration = PluginAgentProvider | PluginAgentAdapter;
