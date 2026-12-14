import type { AgentPermission, AgentRuntimeId, AgentState, RuntimeCapabilities } from "@fctry/core";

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
  | { type: "state"; state: "working" | "idle" | "blocked" }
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
  terminal?: { workspace: string; pane: string; state: AgentState };
}

export interface AgentRuntime {
  readonly id: AgentRuntimeId;
  start(input: RuntimeStart, emit: Emit): Promise<AgentHandle>;
}
