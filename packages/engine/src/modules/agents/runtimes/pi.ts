import { basename } from "node:path";
import { agentPermissionSchema } from "@fctry/core";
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
  spawnStdio,
  startup,
} from "./stdio.ts";
import type { StdioChild } from "./stdio.ts";

/**
 * Pi in RPC mode (`pi --mode rpc`): commands as JSONL on stdin, responses and session events as
 * JSONL on stdout (docs/rpc.md, rpc-commands.md and json.md of pi-coding-agent).
 *
 * A run is working from `agent_start` until `agent_settled`, when Pi has no automatic work left. A
 * prompt Pi handled itself (an extension command) starts no run, so the agent is idle again.
 * Extension dialogs that offer choices (`select`, `confirm`) become permission requests; one that
 * asks for free text (`input`, `editor`) is cancelled, since fctry offers no text answer.
 * A session reopens with `switch_session` on the session file `get_state` reports, so a Pi
 * started with `--no-session` cannot resume.
 */

/** The tool arguments that name what a tool works on, shown in the log. */
const TOOL_SUBJECTS = ["path", "file_path", "command", "pattern", "url"] as const;
const MAX_SUBJECT = 120;

const responseSchema = z.object({
  type: z.literal("response"),
  id: z.string().optional(),
  command: z.string(),
  success: z.boolean(),
  data: z.unknown().optional(),
  error: z.string().optional(),
});
const typedSchema = z.object({ type: z.string() });
const stateSchema = z.object({
  sessionFile: z.string().min(1).optional(),
  model: z.object({ id: z.string() }).optional().catch(undefined),
  thinkingLevel: z.string().optional().catch(undefined),
});
const dispositionSchema = z.object({ disposition: z.string() }).optional();
const switchedSchema = z.object({ cancelled: z.boolean() }).optional();
const queueSchema = z
  .object({ steering: z.array(z.string()), followUp: z.array(z.string()) })
  .optional();

const settledSchema = z.object({ aborted: z.boolean().optional() });
const messageUpdateSchema = z.object({
  assistantMessageEvent: z.object({ type: z.string(), delta: z.string().optional() }),
});
const messageEndSchema = z.object({
  message: z.object({
    role: z.string(),
    model: z.string().optional().catch(undefined),
    stopReason: z.string().optional(),
    errorMessage: z.string().optional(),
  }),
});
const toolStartSchema = z.object({
  toolCallId: z.string(),
  toolName: z.string(),
  args: z.record(z.string(), z.unknown()).nullish(),
});
const toolEndSchema = z.object({
  toolCallId: z.string(),
  toolName: z.string(),
  isError: z.boolean(),
});
const retryStartSchema = z.object({
  attempt: z.number(),
  maxAttempts: z.number(),
  errorMessage: z.string().optional(),
});
const retryEndSchema = z.object({ success: z.boolean(), finalError: z.string().optional() });
const compactionEndSchema = z.object({ errorMessage: z.string().optional() });
const extensionErrorSchema = z.object({ extensionPath: z.string(), error: z.string() });
const dialogSchema = z.discriminatedUnion("method", [
  z.object({
    id: z.string(),
    method: z.literal("select"),
    title: z.string(),
    options: z.array(z.string()),
    timeout: z.number().optional(),
  }),
  z.object({
    id: z.string(),
    method: z.literal("confirm"),
    title: z.string(),
    message: z.string().optional(),
    timeout: z.number().optional(),
  }),
  z.object({ id: z.string(), method: z.enum(["input", "editor"]), title: z.string() }),
  z.object({
    id: z.string(),
    method: z.literal("notify"),
    message: z.string(),
    notifyType: z.string().optional(),
  }),
]);

class PiError extends Error {}

interface Pending {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
}

interface Dialog {
  providerId: string;
  /** The extension UI answer for each option id. */
  answers: Map<string, Record<string, unknown>>;
  timer: NodeJS.Timeout | undefined;
}

class PiConnection {
  readonly name: string;
  readonly out: Outlet;
  child!: StdioChild;
  sessionId: string | null = null;
  capabilities: RuntimeCapabilities = {
    resume: false,
    streaming: true,
    steering: true,
    followUp: true,
    approvals: true,
    terminalAttach: false,
    interrupt: true,
    stop: true,
  };

  #nextId = 0;
  #pending = new Map<string, Pending>();
  /** Between `agent_start` and `agent_settled`. */
  #running = false;
  /** Counts `agent_settled`, so a run that settled before its prompt was answered stays settled. */
  #settled = 0;
  #submitting = false;
  #dialogs = new Map<string, Dialog>();
  #permissionCount = 0;
  #tools = new Map<string, string>();
  #stream: TextStream;
  #stopping: Promise<void> | null = null;
  #started = false;

  constructor(name: string, emit: Emit) {
    this.name = name;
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
      for (const dialog of this.#dialogs.values()) clearTimeout(dialog.timer);
      this.#dialogs.clear();
      this.#stream.flush();
      if (this.#started && this.#stopping === null) {
        const clean = exit.code === 0 && exit.signal === null;
        this.out.emit({ type: "exit", error: clean ? null : error.message });
      }
      this.out.close();
    });
  }

  markStarted(): void {
    this.#started = true;
  }

  malformed(): void {
    this.out.emit({
      type: "log",
      kind: "error",
      text: `${this.name} wrote a line that is not a Pi RPC record; it was ignored`,
    });
  }

  receive(value: unknown): void {
    const typed = typedSchema.safeParse(value);
    if (!typed.success) {
      this.malformed();
      return;
    }
    if (typed.data.type === "response") this.#response(value);
    else if (typed.data.type === "extension_ui_request") this.#dialog(value);
    else this.#event(typed.data.type, value);
  }

  /** Sends a command and resolves with its `data` once Pi answers, bounded by `ms`. */
  call(command: Record<string, unknown>, ms = REQUEST_MS): Promise<unknown> {
    const id = `fctry-${String(++this.#nextId)}`;
    const answer = Promise.withResolvers<unknown>();
    this.#pending.set(id, answer);
    this.child.send({ ...command, id }).catch((error: unknown) => {
      this.#pending.delete(id);
      answer.reject(error instanceof Error ? error : new Error(String(error)));
    });
    return deadline(
      answer.promise,
      ms,
      `${this.name} did not answer ${String(command.type)} within ${String(ms / 1000)} s`,
    ).finally(() => {
      this.#pending.delete(id);
    });
  }

  async open(input: RuntimeStart): Promise<void> {
    if (input.sessionId !== undefined) {
      try {
        const switched = switchedSchema.safeParse(
          await this.call({ type: "switch_session", sessionPath: input.sessionId }),
        );
        if (switched.success && switched.data?.cancelled === true) {
          this.#status(
            "An extension kept Pi from reopening the earlier session; continuing in a new one",
          );
        }
      } catch (error) {
        if (!(error instanceof PiError)) throw error;
        this.#status(`Could not reopen the earlier session (${error.message}); starting a new one`);
      }
    }
    const state = stateSchema.safeParse(await this.call({ type: "get_state" }));
    const file = state.success ? (state.data.sessionFile ?? null) : null;
    this.sessionId = file;
    if (state.success && (state.data.model || state.data.thinkingLevel)) {
      this.out.emit({
        type: "model",
        model: state.data.model?.id,
        effort: state.data.thinkingLevel,
      });
    }
    this.capabilities = { ...this.capabilities, resume: file !== null };
  }

  async prompt(message: string): Promise<void> {
    this.#alive();
    if (this.#running || this.#submitting) {
      throw new Error(`${this.name} is still working; steer, follow up or interrupt it`);
    }
    await this.#submit({ type: "prompt", message });
  }

  async steer(message: string): Promise<void> {
    await this.#queue("steer", message);
  }

  async followUp(message: string): Promise<void> {
    await this.#queue("follow_up", message);
  }

  async interrupt(): Promise<void> {
    this.#alive();
    // The run to end. Declining its dialog can let it settle before Pi answers `clear_queue`, and
    // the turn started on that idle (a handover) is not this interrupt's to abort.
    const generation = this.#settled;
    const cancelled = this.#cancelDialogs();
    if (!this.#running) {
      // A dialog without a run (from an extension command) blocked an idle agent.
      if (cancelled && !this.#submitting) this.#idle();
      return;
    }
    // Queued steering and follow-ups would start the next run right after the abort.
    const cleared = await this.call({ type: "clear_queue" }).catch((error: unknown) => {
      if (error instanceof PiError) return undefined;
      throw error;
    });
    const queue = queueSchema.safeParse(cleared);
    const dropped = queue.success
      ? (queue.data?.steering.length ?? 0) + (queue.data?.followUp.length ?? 0)
      : 0;
    if (dropped > 0) this.#status(`Dropped ${String(dropped)} queued message(s)`);
    // It settled already and reported idle then.
    if (this.#settled !== generation) return;
    // Pi answers `abort` once the session is idle, normally right after `agent_settled`.
    await this.call({ type: "abort" }, INTERRUPT_MS);
    if (this.#settled === generation) this.#idle();
  }

  async respond(requestId: string, optionId: string): Promise<void> {
    const dialog = this.#dialogs.get(requestId);
    if (dialog === undefined) throw new Error(`No open permission request ${requestId}`);
    const answer = dialog.answers.get(optionId);
    if (answer === undefined) {
      throw new Error(`${optionId} is not an option of permission request ${requestId}`);
    }
    this.#close(requestId, dialog);
    await this.child.send({ type: "extension_ui_response", id: dialog.providerId, ...answer });
  }

  stop(): Promise<void> {
    this.#stopping ??= (async () => {
      this.out.close();
      if (!this.child.hasExited()) {
        this.#cancelDialogs();
        // Pi waits for its pending work before it exits on EOF, so end the run first.
        if (this.#running) {
          await this.call({ type: "abort" }, STOP_STEP_MS).catch(() => undefined);
        }
      }
      this.#stream.discard();
      await this.child.stop();
    })();
    return this.#stopping;
  }

  #alive(): void {
    if (this.#stopping !== null || this.child.hasExited()) {
      throw new Error(`${this.name} is no longer running`);
    }
  }

  async #submit(command: Record<string, unknown>): Promise<void> {
    this.#submitting = true;
    const settled = this.#settled;
    try {
      const data = dispositionSchema.safeParse(await this.call(command));
      const disposition = data.success ? data.data?.disposition : undefined;
      // A run that started meanwhile ends with its own `agent_settled`; one that already settled
      // reported idle then. A queued prompt belongs to a run that does the same.
      if (this.#running || this.#settled !== settled) return;
      // `agent_start` may come after the answer.
      if (disposition === "started") this.#working();
      // Nothing runs for a handled prompt; an open dialog keeps the agent blocked until answered.
      else if (disposition === "handled") this.#idle();
    } finally {
      this.#submitting = false;
    }
  }

  async #queue(type: "steer" | "follow_up", message: string): Promise<void> {
    this.#alive();
    if (this.#running) {
      await this.call({ type, message });
      return;
    }
    // Idle: a prompt starts the run; should a run start meanwhile, Pi queues it the same way.
    await this.#submit({
      type: "prompt",
      message,
      streamingBehavior: type === "steer" ? "steer" : "followUp",
    });
  }

  #response(value: unknown): void {
    const parsed = responseSchema.safeParse(value);
    if (!parsed.success) {
      this.malformed();
      return;
    }
    const response = parsed.data;
    if (response.id === undefined) {
      if (!response.success) {
        this.out.emit({
          type: "log",
          kind: "error",
          text: `${this.name} rejected a command: ${response.error ?? "unknown error"}`,
        });
      }
      return;
    }
    const pending = this.#pending.get(response.id);
    if (pending === undefined) return;
    this.#pending.delete(response.id);
    if (response.success) pending.resolve(response.data);
    else pending.reject(new PiError(response.error ?? `${response.command} failed`));
  }

  #event(type: string, value: unknown): void {
    switch (type) {
      case "agent_start":
        if (!this.#running) this.#working();
        return;
      case "agent_settled": {
        this.#settled++;
        const settled = settledSchema.safeParse(value);
        if (settled.success && settled.data.aborted === true) {
          this.#status("The turn was interrupted");
        }
        this.#idle();
        return;
      }
      case "message_update": {
        const update = messageUpdateSchema.safeParse(value);
        // Thinking deltas are never logged.
        if (
          update.success &&
          update.data.assistantMessageEvent.type === "text_delta" &&
          update.data.assistantMessageEvent.delta !== undefined
        ) {
          this.#stream.push(update.data.assistantMessageEvent.delta);
        }
        return;
      }
      case "message_end": {
        this.#stream.flush();
        const end = messageEndSchema.safeParse(value);
        if (end.success && end.data.message.role === "assistant") {
          const { stopReason, errorMessage, model } = end.data.message;
          if (model) this.out.emit({ type: "model", model });
          if (stopReason === "error") this.#error(errorMessage ?? "The model request failed");
        }
        return;
      }
      case "tool_execution_start": {
        const start = toolStartSchema.safeParse(value);
        if (!start.success) return;
        const label = toolLabel(start.data.toolName, start.data.args ?? {});
        this.#tools.set(start.data.toolCallId, label);
        this.#stream.flush();
        this.out.emit({ type: "log", kind: "tool", text: label });
        return;
      }
      case "tool_execution_end": {
        const end = toolEndSchema.safeParse(value);
        if (!end.success) return;
        const label = this.#tools.get(end.data.toolCallId) ?? end.data.toolName;
        this.#tools.delete(end.data.toolCallId);
        if (end.data.isError) {
          this.#stream.flush();
          this.out.emit({ type: "log", kind: "tool", text: `${label} failed` });
        }
        return;
      }
      case "auto_retry_start": {
        const retry = retryStartSchema.safeParse(value);
        if (!retry.success) return;
        const { attempt, maxAttempts, errorMessage } = retry.data;
        const why = errorMessage === undefined ? "" : ` after: ${errorMessage}`;
        this.#status(`Retrying (${String(attempt)}/${String(maxAttempts)})${why}`);
        return;
      }
      case "auto_retry_end": {
        const retry = retryEndSchema.safeParse(value);
        if (retry.success && !retry.data.success) {
          this.#error(retry.data.finalError ?? "Retrying the model request failed");
        }
        return;
      }
      case "compaction_start":
        this.#status("Compacting the conversation");
        return;
      case "compaction_end": {
        const end = compactionEndSchema.safeParse(value);
        if (end.success && end.data.errorMessage !== undefined) {
          this.#error(`Compaction failed: ${end.data.errorMessage}`);
        }
        return;
      }
      case "extension_error": {
        const failure = extensionErrorSchema.safeParse(value);
        if (failure.success) {
          this.#error(
            `Extension ${basename(failure.data.extensionPath)} failed: ${failure.data.error}`,
          );
        }
        return;
      }
    }
  }

  #dialog(value: unknown): void {
    const parsed = dialogSchema.safeParse(value);
    // Widgets, status lines, titles and editor text are for a terminal; fctry has none.
    if (!parsed.success) return;
    const request = parsed.data;
    switch (request.method) {
      case "notify":
        if (request.notifyType === "error") this.#error(request.message);
        else this.#status(request.message);
        return;
      case "input":
      case "editor":
        this.#decline(request.id);
        this.#status(
          `Pi asked for text ("${request.title}"); fctry cannot answer it, so it was cancelled`,
        );
        return;
      case "select":
      case "confirm":
        break;
    }
    if (this.#stopping !== null) {
      this.#decline(request.id);
      return;
    }
    let permission: AgentPermission;
    const answers = new Map<string, Record<string, unknown>>();
    if (request.method === "select") {
      const options = request.options.map((option, index) => {
        answers.set(String(index), { value: option });
        return { id: String(index), name: option, kind: "select" };
      });
      permission = { requestId: request.id, title: request.title, options };
    } else {
      answers.set("yes", { confirmed: true });
      answers.set("no", { confirmed: false });
      permission = {
        requestId: request.id,
        title: request.message ? `${request.title}: ${request.message}` : request.title,
        options: [
          { id: "yes", name: "Yes", kind: "allow_once" },
          { id: "no", name: "No", kind: "reject_once" },
        ],
      };
    }
    if (permission.options.length === 0 || !agentPermissionSchema.safeParse(permission).success) {
      // A blank dialog id could not be answered by a person, nor stored with the run.
      this.#decline(request.id);
      this.#status("Declined a dialog fctry could not read");
      return;
    }
    // Extensions can reuse their ids, even within a run. A delayed click must never answer a
    // later question. Two outstanding dialogs with the same wire id cannot be answered safely.
    for (const [key, open] of this.#dialogs) {
      if (open.providerId !== request.id) continue;
      this.#decline(request.id);
      this.#close(key, open);
      this.#status("Declined an ambiguous Pi dialog");
      return;
    }
    const requestId = `permission-${String(++this.#permissionCount)}`;
    permission.requestId = requestId;
    const dialog: Dialog = { providerId: request.id, answers, timer: undefined };
    if (request.timeout !== undefined) {
      // Pi answers a dialog with a timeout itself once it runs out.
      dialog.timer = setTimeout(() => {
        if (this.#dialogs.get(requestId) !== dialog) return;
        this.#close(requestId, dialog);
        this.#status(`"${permission.title}" timed out without an answer`);
      }, request.timeout);
      dialog.timer.unref();
    }
    this.#dialogs.set(requestId, dialog);
    this.#stream.flush();
    this.out.emit({ type: "permission", permission });
    this.out.emit({ type: "state", state: "blocked" });
  }

  /** Forgets an answered dialog and returns to the state behind it. */
  #close(requestId: string, dialog: Dialog): void {
    clearTimeout(dialog.timer);
    this.#dialogs.delete(requestId);
    this.out.emit({ type: "resolved", requestId });
    // A prompt Pi has not answered yet still decides between a run and idle.
    if (this.#dialogs.size === 0) {
      this.out.emit({
        type: "state",
        state: this.#running || this.#submitting ? "working" : "idle",
      });
    }
  }

  /** Declines every open dialog; whether there was one. */
  #cancelDialogs(): boolean {
    const any = this.#dialogs.size > 0;
    for (const [requestId, dialog] of this.#dialogs) {
      clearTimeout(dialog.timer);
      this.#dialogs.delete(requestId);
      this.#decline(dialog.providerId);
      this.out.emit({ type: "resolved", requestId });
    }
    return any;
  }

  #decline(id: string): void {
    this.child.send({ type: "extension_ui_response", id, cancelled: true }).catch(() => undefined);
  }

  #working(): void {
    this.#running = true;
    this.out.emit({ type: "state", state: "working" });
  }

  #idle(): void {
    this.#running = false;
    this.#stream.flush();
    this.#tools.clear();
    if (this.#dialogs.size === 0) this.out.emit({ type: "state", state: "idle" });
  }

  #status(text: string): void {
    this.#stream.flush();
    this.out.emit({ type: "log", kind: "status", text });
  }

  #error(text: string): void {
    this.#stream.flush();
    this.out.emit({ type: "log", kind: "error", text });
  }
}

/** `bash ls -la`, `read src/index.ts`: the tool and what it works on, on one bounded line. */
function toolLabel(tool: string, args: Record<string, unknown>): string {
  const subject = TOOL_SUBJECTS.map((key) => args[key]).find((v) => typeof v === "string");
  if (typeof subject !== "string" || subject.trim() === "") return tool;
  const line = subject.replace(/\s+/g, " ").trim();
  return `${tool} ${line.length > MAX_SUBJECT ? `${line.slice(0, MAX_SUBJECT - 1)}…` : line}`;
}

export const piRuntime: AgentRuntime = {
  id: "pi",
  async start(input: RuntimeStart, emit: Emit): Promise<AgentHandle> {
    const connection = new PiConnection(basename(input.command[0]), emit);
    const child = await spawnStdio(input.command, input.cwd, agentEnv(input), {
      record: (value) => {
        connection.receive(value);
      },
      malformed: () => {
        connection.malformed();
      },
    });
    connection.attach(child);
    // An extension can wait on a dialog before Pi answers the first prompt, so its answer cannot
    // wait for the handle this start returns.
    input.onResponder?.((requestId, optionId) => connection.respond(requestId, optionId));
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
      steer: (message) => connection.steer(message),
      followUp: (message) => connection.followUp(message),
      interrupt: () => connection.interrupt(),
      stop: () => connection.stop(),
      respond: (requestId, optionId) => connection.respond(requestId, optionId),
    };
  },
};
