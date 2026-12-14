import { basename } from "node:path";
import { agentPermissionSchema, FctryError } from "@fctry/core";
import type { AgentPermission, RuntimeCapabilities } from "@fctry/core";
import { z } from "zod";
import type { AgentHandle, AgentRuntime, Emit, RuntimeStart } from "../runtime.ts";
import {
  INTERRUPT_MS,
  Outlet,
  REQUEST_MS,
  STOP_STEP_MS,
  TextStream,
  agentEnv,
  deadline,
  exitMessage,
  resolveProgram,
  spawnStdio,
  startup,
} from "./stdio.ts";
import type { StdioChild } from "./stdio.ts";

/**
 * An agent spoken to over the Agent Client Protocol, version 1 (agentclientprotocol.com): JSON-RPC
 * 2.0 as LF-delimited records on the agent's stdio. Claude Code through `claude-agent-acp` first.
 *
 * fctry is a client without a file system or terminal of its own: it advertises neither, answers
 * every other agent request with "method not found", and only lets a person answer a permission
 * request with one of the options the agent offered.
 */

const PROTOCOL_VERSION = 1;
/** JSON-RPC: the agent asked for a method fctry does not implement. */
const METHOD_NOT_FOUND = -32601;
/** ACP: the agent needs `authenticate` first, which needs a person at a terminal. */
const AUTH_REQUIRED = -32000;

type RpcId = number | string;

const idSchema = z.union([z.number(), z.string()]);
const rpcErrorSchema = z.object({ code: z.number(), message: z.string() });
const messageSchema = z.union([
  z.object({ id: idSchema, method: z.string(), params: z.unknown().optional() }),
  z.object({ method: z.string(), params: z.unknown().optional() }),
  z.object({ id: idSchema, error: rpcErrorSchema }),
  z.object({ id: idSchema, result: z.unknown() }),
]);

const initializeSchema = z.object({
  protocolVersion: z.number(),
  agentCapabilities: z
    .object({
      loadSession: z.boolean().optional(),
      sessionCapabilities: z.object({ resume: z.unknown().optional() }).optional(),
    })
    .optional(),
});
const newSessionSchema = z.object({ sessionId: z.string().min(1) });
const configOptions = z.array(
  z.object({
    id: z.string(),
    category: z.string().nullish(),
    currentValue: z.unknown(),
  }),
);
const sessionConfig = z.object({
  models: z.object({ currentModelId: z.string() }).optional().catch(undefined),
  configOptions: configOptions.optional().catch(undefined),
});
const promptResultSchema = z.object({
  stopReason: z.enum(["end_turn", "cancelled", "max_tokens", "max_turn_requests", "refusal"]),
});

const permissionSchema = z.object({
  sessionId: z.string(),
  toolCall: z.object({ toolCallId: z.string(), title: z.string().nullish() }),
  options: z.array(z.object({ optionId: z.string(), name: z.string(), kind: z.string() })).min(1),
});

const updateSchema = z.object({
  sessionId: z.string(),
  update: z.discriminatedUnion("sessionUpdate", [
    z.object({ sessionUpdate: z.literal("config_option_update"), configOptions }),
    z.object({
      sessionUpdate: z.literal("agent_message_chunk"),
      content: z.object({ type: z.string(), text: z.string().optional() }),
    }),
    z.object({
      sessionUpdate: z.literal("tool_call"),
      toolCallId: z.string(),
      title: z.string(),
      status: z.string().nullish(),
    }),
    z.object({
      sessionUpdate: z.literal("tool_call_update"),
      toolCallId: z.string(),
      title: z.string().nullish(),
      status: z.string().nullish(),
    }),
  ]),
});

/** What a stop reason other than a finished turn tells the person watching. */
const STOP_REASONS: Record<string, string> = {
  cancelled: "The turn was interrupted",
  max_tokens: "The turn ended: the agent reached its token limit",
  max_turn_requests: "The turn ended: the agent reached its request limit",
  refusal: "The turn ended: the agent refused to continue",
};

class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

interface Pending {
  /** On session setup, null for a new id or the id being reopened. */
  opening?: string | null;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

interface OpenPermission {
  rpcId: RpcId;
  options: readonly string[];
}

class AcpConnection {
  readonly name: string;
  readonly out: Outlet;
  child!: StdioChild;
  sessionId: string | null = null;
  capabilities: RuntimeCapabilities = {
    resume: false,
    streaming: true,
    steering: false,
    followUp: true,
    approvals: true,
    terminalAttach: false,
    interrupt: true,
    stop: true,
  };

  #nextId = 0;
  #pending = new Map<RpcId, Pending>();
  /** Cancellation waits for cleanup; only an unanswered wire request can receive updates. */
  #turn: PromiseWithResolvers<undefined> | null = null;
  #turnId: number | null = null;
  readonly #followUps: string[] = [];
  readonly #canFollowUp: RuntimeStart["canFollowUp"];
  #cancelling = false;
  #permissions = new Map<string, OpenPermission>();
  #permissionCount = 0;
  #tools = new Map<string, string>();
  #stream: TextStream;
  #stopping: Promise<void> | null = null;
  #started = false;

  constructor(name: string, emit: Emit, canFollowUp: RuntimeStart["canFollowUp"]) {
    this.name = name;
    this.#canFollowUp = canFollowUp;
    this.out = new Outlet(emit);
    this.#stream = new TextStream((text) => {
      this.out.emit({ type: "log", kind: "message", text });
    });
  }

  attach(child: StdioChild): void {
    this.child = child;
    void child.exited.then((exit) => {
      const error = new Error(exitMessage(this.name, exit, child.stderr()));
      for (const pending of this.#pending.values()) pending.reject(error);
      this.#pending.clear();
      this.#permissions.clear();
      this.#stream.flush();
      if (this.#started && this.#stopping === null) {
        const clean = exit.code === 0 && exit.signal === null;
        this.out.emit({ type: "exit", error: clean ? null : error.message });
      }
      this.out.close();
      this.#turn?.resolve(undefined);
      this.#turn = null;
    });
  }

  receive(value: unknown): void {
    const parsed = messageSchema.safeParse(value);
    if (!parsed.success) {
      this.malformed();
      return;
    }
    const message = parsed.data;
    if ("method" in message) {
      if ("id" in message) this.#request(message.id, message.method, message.params);
      else if (message.method === "session/update") this.#update(message.params);
      return;
    }
    const pending = this.#pending.get(message.id);
    if (pending === undefined) return;
    this.#pending.delete(message.id);
    // Close the wire turn synchronously, including for late frames in this same stdout chunk.
    if (message.id === this.#turnId) this.#turnId = null;
    if ("error" in message) {
      pending.reject(new RpcError(message.error.code, message.error.message));
      return;
    }
    // Establish the session on the wire, before any config updates in the same stdout chunk.
    if (pending.opening !== undefined) {
      const sessionId =
        pending.opening ?? newSessionSchema.safeParse(message.result).data?.sessionId;
      if (!sessionId) {
        pending.reject(new Error(`${this.name} answered session/new without a session id`));
        return;
      }
      this.sessionId = sessionId;
      this.#config(message.result);
    }
    pending.resolve(message.result);
  }

  malformed(): void {
    this.out.emit({
      type: "log",
      kind: "error",
      text: `${this.name} wrote a line that is not an ACP message; it was ignored`,
    });
  }

  /** Sends a request; `sent` settles once it is written, `result` with the agent's answer. */
  call(
    method: string,
    params: unknown,
    opening?: string | null,
  ): { sent: Promise<void>; result: Promise<unknown> } {
    const id = ++this.#nextId;
    const answer = Promise.withResolvers<unknown>();
    this.#pending.set(
      id,
      opening === undefined ? answer : { resolve: answer.resolve, reject: answer.reject, opening },
    );
    if (method === "session/prompt") this.#turnId = id;
    const sent = this.child.send({ jsonrpc: "2.0", id, method, params });
    sent.catch((error: unknown) => {
      this.#pending.delete(id);
      if (this.#turnId === id) this.#turnId = null;
      answer.reject(error instanceof Error ? error : new Error(String(error)));
    });
    return { sent, result: answer.promise };
  }

  /** A handshake request, bounded by {@link REQUEST_MS}. */
  ask(method: string, params: unknown, opening?: string | null): Promise<unknown> {
    return deadline(
      this.call(method, params, opening).result,
      REQUEST_MS,
      `${this.name} did not answer ${method} within ${String(REQUEST_MS / 1000)} s`,
    );
  }

  async open(input: RuntimeStart): Promise<void> {
    const init = initializeSchema.safeParse(
      await this.ask("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        // Only what fctry implements: no file system, no terminal.
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      }),
    );
    if (!init.success) throw new Error(`${this.name} answered initialize with an invalid result`);
    if (init.data.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error(
        `${this.name} speaks ACP version ${String(init.data.protocolVersion)}; fctry supports version ${String(PROTOCOL_VERSION)}`,
      );
    }
    const agent = init.data.agentCapabilities;
    const canResume = agent?.sessionCapabilities?.resume != null;
    const canLoad = agent?.loadSession === true;
    this.capabilities = { ...this.capabilities, resume: canResume || canLoad };

    const session = {
      cwd: input.cwd,
      mcpServers: [
        {
          name: "fctry",
          command: resolveProgram("fctry"),
          args: ["mcp"],
          env: [
            { name: "FCTRY_HOME", value: input.home },
            { name: "FCTRY_ACTOR", value: "agent" },
          ],
        },
      ],
    };

    if (input.sessionId !== undefined) {
      if (canResume || canLoad) {
        try {
          await this.ask(
            canResume ? "session/resume" : "session/load",
            {
              ...session,
              sessionId: input.sessionId,
            },
            input.sessionId,
          );
          return;
        } catch (error) {
          if (!(error instanceof RpcError)) throw error;
          this.#status(
            `Could not reopen the earlier session (${error.message}); starting a new one`,
          );
        }
      } else {
        this.#status(`${this.name} cannot reopen sessions; starting a new one`);
      }
    }

    try {
      await this.ask("session/new", session, null);
    } catch (error) {
      if (error instanceof RpcError && error.code === AUTH_REQUIRED) {
        throw new Error(`${this.name} needs you to log in first: ${error.message}`);
      }
      throw error;
    }
  }

  #config(result: unknown) {
    const parsed = sessionConfig.safeParse(result);
    if (!parsed.success) return;
    let model = parsed.data.models?.currentModelId;
    let effort: string | undefined;
    for (const { id, category, currentValue } of parsed.data.configOptions ?? []) {
      if (typeof currentValue !== "string") continue;
      if (category === "model" || id === "model") model = currentValue;
      if (category === "thought_level" || id === "effort" || id === "reasoning_effort") {
        effort = currentValue;
      }
    }
    if (model || effort) this.out.emit({ type: "model", model, effort });
  }

  markStarted(): void {
    this.#started = true;
  }

  /** ACP v1 has no steering command. Serialize follow-ups locally, never across sessions. */
  followUp(message: string): Promise<void> {
    if (this.#turnId === null || this.#cancelling || this.#stopping || this.child.hasExited()) {
      return Promise.reject(
        new FctryError("conflict", `${this.name} has no running turn for a follow-up`),
      );
    }
    if (this.#followUps.length >= 16) {
      return Promise.reject(new FctryError("conflict", "The agent's follow-up queue is full."));
    }
    this.#followUps.push(message);
    this.#status(`Queued follow-up ${String(this.#followUps.length)}.`);
    return Promise.resolve();
  }

  #dropFollowUps(): void {
    if (!this.#followUps.length) return;
    this.#status(`Dropped ${String(this.#followUps.length)} queued follow-up(s).`);
    this.#followUps.length = 0;
  }

  async prompt(message: string): Promise<void> {
    if (this.#stopping !== null || this.child.hasExited()) {
      throw new Error(`${this.name} is no longer running`);
    }
    if (this.#turn !== null) {
      throw new Error(`${this.name} is still working; interrupt it or wait until it is idle`);
    }
    const turn = Promise.withResolvers<undefined>();
    this.#turn = turn;
    this.#tools.clear();
    this.#cancelling = false;
    this.out.emit({ type: "state", state: "working" });
    const { sent, result } = this.call("session/prompt", {
      sessionId: this.sessionId,
      prompt: [{ type: "text", text: message }],
    });
    let completed = false;
    void result
      .then((value) => {
        const parsed = promptResultSchema.safeParse(value);
        if (!parsed.success) {
          // A bare acknowledgement is not a v1 completion. This connection cannot safely take
          // another turn: the provider may still be executing the current one.
          this.#stream.flush();
          this.out.emit({
            type: "exit",
            error: "ACP v1 session/prompt returned no valid stopReason.",
          });
          void this.stop();
          return;
        }
        const reason = parsed.data.stopReason;
        completed = reason === "end_turn";
        const note = Object.hasOwn(STOP_REASONS, reason) ? STOP_REASONS[reason] : undefined;
        this.#stream.flush();
        if (note !== undefined) this.#status(note);
      })
      .catch((error: unknown) => {
        if (this.child.hasExited()) return;
        this.#stream.flush();
        this.out.emit({
          type: "log",
          kind: "error",
          text: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        if (this.#turn !== turn) return;
        this.#turn = null;
        this.#cancelPermissions();
        turn.resolve(undefined);
        if (this.child.hasExited() || this.#stopping) return;
        // Only a normal completion can hand the same slot to the next turn. Never report a
        // transient idle state between prompts or replay them after a stop, refusal or role change.
        if (
          this.#followUps.length &&
          completed &&
          !this.#cancelling &&
          this.#canFollowUp?.() !== false
        ) {
          const next = this.#followUps.shift();
          if (next !== undefined) {
            // A failed pipe write also rejects the turn result, which logs it and releases the slot.
            void this.prompt(next).catch(() => undefined);
            return;
          }
        }
        this.#dropFollowUps();
        this.out.emit({ type: "state", state: "idle" });
      });
    // A failed write also fails `result`, which ends the turn above.
    await sent;
  }

  async interrupt(): Promise<void> {
    const turn = this.#turn;
    if (turn === null || this.child.hasExited()) return;
    // An agent that stopped reading its stdin holds the cancel back too; the deadline covers both.
    await deadline(
      this.#cancel().then(() => turn.promise),
      INTERRUPT_MS,
      `${this.name} did not end its turn within ${String(INTERRUPT_MS / 1000)} s of being interrupted`,
    );
  }

  async respond(requestId: string, optionId: string): Promise<void> {
    const open = this.#permissions.get(requestId);
    if (open === undefined) throw new Error(`No open permission request ${requestId}`);
    if (!open.options.includes(optionId)) {
      throw new Error(`${optionId} is not an option of permission request ${requestId}`);
    }
    this.#permissions.delete(requestId);
    await this.child.send({
      jsonrpc: "2.0",
      id: open.rpcId,
      result: { outcome: { outcome: "selected", optionId } },
    });
    this.out.emit({ type: "resolved", requestId });
    if (this.#permissions.size === 0) {
      this.out.emit({ type: "state", state: this.#turn !== null ? "working" : "idle" });
    }
  }

  stop(): Promise<void> {
    this.#stopping ??= (async () => {
      this.out.close();
      const turn = this.#turn;
      if (turn !== null && !this.child.hasExited()) {
        // Let the agent end the turn cleanly, so the session it keeps is whole. An agent that does
        // not read its stdin holds the cancel back, so the deadline covers writing it too.
        await deadline(
          this.#cancel().then(() => turn.promise),
          STOP_STEP_MS,
          "",
        ).catch(() => undefined);
      }
      this.#stream.discard();
      await this.child.stop();
    })();
    return this.#stopping;
  }

  /** Cancels the turn: every open permission request answered "cancelled", then `session/cancel`. */
  async #cancel(): Promise<void> {
    this.#cancelling = true;
    this.#dropFollowUps();
    this.#cancelPermissions();
    await this.child.send({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId: this.sessionId },
    });
  }

  #cancelPermissions(): void {
    for (const [requestId, open] of this.#permissions) {
      this.#permissions.delete(requestId);
      this.child
        .send({ jsonrpc: "2.0", id: open.rpcId, result: { outcome: { outcome: "cancelled" } } })
        .catch(() => undefined);
      this.out.emit({ type: "resolved", requestId });
    }
  }

  #request(id: RpcId, method: string, params: unknown): void {
    if (method !== "session/request_permission") {
      this.child
        .send({
          jsonrpc: "2.0",
          id,
          error: { code: METHOD_NOT_FOUND, message: `Method not found: ${method}` },
        })
        .catch(() => undefined);
      return;
    }
    const parsed = permissionSchema.safeParse(params);
    const decline = () => {
      this.child
        .send({ jsonrpc: "2.0", id, result: { outcome: { outcome: "cancelled" } } })
        .catch(() => undefined);
    };
    if (!parsed.success || parsed.data.sessionId !== this.sessionId) {
      // Fail closed: what fctry cannot show a person exactly is never allowed.
      decline();
      this.#status("Declined a permission request fctry could not read");
      return;
    }
    if (this.#turnId === null || this.#cancelling || this.#stopping !== null) {
      decline();
      return;
    }
    const { toolCall, options } = parsed.data;
    const permission: AgentPermission = {
      requestId: `permission-${String(++this.#permissionCount)}`,
      title: toolCall.title ?? this.#tools.get(toolCall.toolCallId) ?? "Permission requested",
      options: options.map((o) => ({ id: o.optionId, name: o.name, kind: o.kind })),
    };
    const ids = new Set(options.map((o) => o.optionId));
    if (!agentPermissionSchema.safeParse(permission).success || ids.size !== options.length) {
      // A blank or repeated option id could not be answered exactly, nor stored with the run.
      decline();
      this.#status("Declined a permission request fctry could not read");
      return;
    }
    this.#permissions.set(permission.requestId, { rpcId: id, options: [...ids] });
    this.#stream.flush();
    this.out.emit({ type: "permission", permission });
    this.out.emit({ type: "state", state: "blocked" });
  }

  #update(params: unknown): void {
    const parsed = updateSchema.safeParse(params);
    // Thoughts, plans, commands and modes are not logged; nor is anything for another session.
    if (!parsed.success || parsed.data.sessionId !== this.sessionId) return;
    const update = parsed.data.update;
    if (update.sessionUpdate === "config_option_update") {
      this.#config(update);
      return;
    }
    // Ignore replayed history during session/load and late turn frames.
    if (this.#turnId === null) return;
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
        if (update.content.type === "text" && update.content.text !== undefined) {
          this.#stream.push(update.content.text);
        }
        return;
      case "tool_call":
        this.#tools.set(update.toolCallId, update.title);
        this.#stream.flush();
        this.out.emit({ type: "log", kind: "tool", text: update.title });
        if (update.status === "failed") this.#toolFailed(update.title);
        return;
      case "tool_call_update": {
        const title = update.title ?? this.#tools.get(update.toolCallId) ?? update.toolCallId;
        this.#tools.set(update.toolCallId, title);
        if (update.status === "failed") this.#toolFailed(title);
        return;
      }
    }
  }

  #toolFailed(title: string): void {
    this.#stream.flush();
    this.out.emit({ type: "log", kind: "tool", text: `${title} failed` });
  }

  #status(text: string): void {
    this.#stream.flush();
    this.out.emit({ type: "log", kind: "status", text });
  }
}

export const acpRuntime: AgentRuntime = {
  id: "acp",
  async start(input: RuntimeStart, emit: Emit): Promise<AgentHandle> {
    const connection = new AcpConnection(basename(input.command[0]), emit, input.canFollowUp);
    const child = await spawnStdio(input.command, input.cwd, agentEnv(input), {
      record: (value) => {
        connection.receive(value);
      },
      malformed: () => {
        connection.malformed();
      },
    });
    connection.attach(child);
    await startup(
      input.signal,
      child,
      (async () => {
        await connection.open(input);
        input.beforePrompt?.();
        await connection.prompt(input.prompt);
      })(),
    );
    connection.markStarted();
    if (child.hasExited()) {
      throw new Error(exitMessage(connection.name, await child.exited, child.stderr()));
    }
    input.signal.addEventListener("abort", () => void connection.stop(), { once: true });
    return {
      sessionId: connection.sessionId,
      capabilities: connection.capabilities,
      prompt: (message) => connection.prompt(message),
      followUp: (message) => connection.followUp(message),
      interrupt: () => connection.interrupt(),
      stop: () => connection.stop(),
      respond: (requestId, optionId) => connection.respond(requestId, optionId),
    };
  },
};
