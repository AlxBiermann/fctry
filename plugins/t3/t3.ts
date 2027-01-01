import { randomUUID } from "node:crypto";
import { FctryError, type T3Run } from "@fctry/core";
import type { AgentHandle, AgentRuntime, Emit, RuntimeEvent, RuntimeStart } from "@fctry/core";
import type { T3Client } from "./client.ts";
import {
  busy,
  call,
  canonical,
  ended,
  findProject,
  threadLink,
  validateAnswers,
  waitingForTask,
  type Thread,
  type ThreadItem,
  type ThreadPage,
} from "./t3-protocol.ts";

export interface T3RuntimeOptions {
  repoPath: string;
  client: T3Client;
  modelSelection?: { instanceId: string; model: string };
  recover?: T3Run;
  pollMs?: number;
}

type State = Extract<RuntimeEvent, { type: "state" }>["state"];
const supervised = "approval-required";
const PAGE = { view: "messages", limit: 50, runLimit: 10, maxCharsPerItem: 20_000 };

/**
 * One fctry role owns one T3 conversation. A thread can outlive the daemon, so connection
 * loss is never a reason to create a replacement thread or repeat a message. Reconnecting
 * observes the saved run. Only an explicit resume sends the handover.
 */
class T3Connection implements AgentHandle {
  readonly capabilities = {
    resume: true,
    streaming: true,
    steering: true,
    followUp: true,
    approvals: false,
    terminalAttach: false,
    interrupt: true,
    stop: true,
  };
  readonly #options: T3RuntimeOptions;
  readonly #input: RuntimeStart;
  readonly #emit: Emit;
  readonly #client: T3Client;
  readonly #lifetime = new AbortController();
  #root!: string;
  #cwd!: string;
  #run!: T3Run;
  #verified = false;
  #state: State | undefined;
  #lastProblem: string | undefined;
  #model: string | undefined;
  #timer: NodeJS.Timeout | undefined;
  #reading: AbortController | undefined;
  #writing: Promise<void> | undefined;
  #closed: Promise<void> | undefined;
  #queued: string[] = [];
  #partial: { id: string; text: string } | undefined;

  constructor(options: T3RuntimeOptions, input: RuntimeStart, emit: Emit) {
    this.#options = options;
    this.#input = input;
    this.#emit = emit;
    this.#client = options.client;
  }

  get sessionId() {
    return this.#run.threadId;
  }

  async open() {
    const { signal, cwd, sessionId, prompt, beforePrompt } = this.#input;
    signal.throwIfAborted();
    signal.addEventListener("abort", this.#aborted, { once: true });
    const root = canonical(this.#options.repoPath);
    const directory = canonical(cwd);
    if (!root || !directory) throw new Error("The project or worktree directory is missing.");
    this.#root = root;
    this.#cwd = directory;
    if (this.#options.recover) {
      const saved = this.#options.recover;
      // Questions may have been answered and permissions may have changed while offline.
      this.#bind({
        ...saved,
        question: undefined,
        approval: false,
        link: threadLink(saved.link, saved.threadId),
      });
      this.#report("unknown");
      this.#schedule(0);
      return;
    }

    const { id: projectId, defaultModelSelection } = await findProject(this.#client, signal, root);
    this.#verified = true;
    if (sessionId === undefined) {
      signal.throwIfAborted();
      if (defaultModelSelection === null && !this.#options.modelSelection)
        throw new FctryError(
          "conflict",
          "Choose a provider and model for this role in Settings → Agents or set a project default in T3 Code.",
        );
      beforePrompt?.();
      await this.#launch(projectId, signal);
    } else {
      this.#run = { threadId: sessionId, projectId, runId: null };
      const { thread, items } = await this.#read(signal, { limit: 1 });
      if (busy(thread))
        throw new Error("The T3 Code thread is busy. Finish its current turn first.");
      if (!this.#sameModel(thread))
        throw new Error("The T3 Code model changed. Check the original thread before resuming.");
      // Start after the last existing message. Older messages belong to the previous run.
      this.#run.afterPosition = items.at(-1)?.position;
      this.#run.link = threadLink(thread.link, sessionId);
      signal.throwIfAborted();
      beforePrompt?.();
      await this.#post(prompt, "queue", signal);
    }
    this.#schedule(0);
  }

  async #launch(projectId: string, signal: AbortSignal) {
    const clientRequestId = randomUUID();
    const workspaceStrategy =
      this.#root === this.#cwd
        ? { type: "root" }
        : { type: "existing_worktree", worktreePath: this.#cwd };
    const { modelSelection } = this.#options;
    const launch = await call(this.#client, signal, "t3_thread_launch", {
      clientRequestId,
      projectId,
      workspaceStrategy,
      title: this.#input.label,
      message: this.#input.prompt,
      runtimeMode: supervised,
      interactionMode: "default",
      ...(modelSelection && { modelSelection }),
    }).catch(async () => {
      signal.throwIfAborted();
      // The server may have accepted the launch before its reply was lost. Query the exact
      // operation in this session. Even an empty list is not proof that no agent started.
      const list = await call(this.#client, signal, "t3_thread_list", {
        projectId,
        clientRequestId,
      }).catch(() => undefined);
      signal.throwIfAborted();
      const row = list?.threads.length === 1 ? list.threads[0] : undefined;
      if (row?.projectId === projectId && row.latestRunId) {
        // The key identifies a thread, not its latest turn. Someone could already have
        // sent a different prompt there while the launch response was in flight.
        this.#run = { projectId, threadId: row.threadId, runId: row.latestRunId };
        const page = await this.#read(signal, { limit: 1 }).catch(() => undefined);
        signal.throwIfAborted();
        if (page?.thread.runCount === 1 && this.#owns(page.thread))
          return { ...row, runId: row.latestRunId, modelSelection: undefined };
      }
      throw new FctryError(
        "conflict",
        "T3 Code did not confirm the launch. Check T3 Code before trying again.",
      );
    });
    if (launch.projectId !== projectId || launch.runId === null)
      throw new FctryError(
        "conflict",
        "Cannot verify the T3 Code project or turn. Check the thread before trying again.",
      );
    this.#bind({
      projectId,
      threadId: launch.threadId,
      runId: launch.runId,
      link: threadLink(launch.link, launch.threadId),
    });
    this.#showModel(launch.modelSelection?.model);
    this.#report("working");
  }

  #bind(value: T3Run) {
    this.#run = value;
    this.#emit({ type: "t3", value });
  }

  #showModel(model?: string) {
    if (!model || model === this.#model) return;
    this.#model = model;
    this.#emit({ type: "model", model });
  }

  #report(state: State) {
    if (this.#state === state) return;
    this.#state = state;
    if (state !== "unknown") this.#lastProblem = undefined;
    this.#emit({ type: "state", state });
  }

  #log(text: string, kind: "message" | "error" | "status" = "status") {
    this.#emit({ type: "log", kind, text });
  }

  #dropQueue() {
    if (!this.#queued.length) return;
    this.#queued = [];
    this.#log("Discarded unsent T3 Code follow-ups.");
  }

  #unavailable(message: string) {
    this.#dropQueue();
    if (this.#run.question || this.#run.approval)
      this.#bind({ ...this.#run, question: undefined, approval: false });
    if (this.#lastProblem !== message) {
      this.#log(message, "error");
      this.#lastProblem = message;
    }
    this.#report("unknown");
  }

  async #read(signal: AbortSignal, args: Record<string, unknown> = {}) {
    if (!this.#verified) {
      const { id: projectId } = await findProject(this.#client, signal, this.#root);
      if (projectId !== this.#run.projectId)
        throw new FctryError("conflict", "The T3 Code project changed.");
      this.#verified = true;
    }
    const page = await call(this.#client, signal, "t3_thread_read", {
      threadId: this.sessionId,
      ...PAGE,
      ...args,
    });
    const { thread } = page;
    if (
      thread.threadId !== this.sessionId ||
      thread.projectId !== this.#run.projectId ||
      thread.archived ||
      thread.readOnly ||
      thread.movedTo != null ||
      thread.parentThreadId != null ||
      thread.delegatedFrom != null ||
      thread.runtimeMode !== supervised ||
      canonical(thread.worktreePath ?? this.#root) !== this.#cwd
    ) {
      throw new FctryError(
        "conflict",
        "The T3 Code thread, workspace or permission mode changed. Check it in T3 Code.",
      );
    }
    return page;
  }

  /** A direct user turn in T3 is not ours to interrupt, answer, or steer. */
  #owns(thread: Thread) {
    return (
      (thread.activeRunId === null || thread.activeRunId === this.#run.runId) &&
      thread.latestRunId === this.#run.runId
    );
  }

  #sameModel(thread: Thread) {
    const selected = this.#options.modelSelection;
    return (
      !selected ||
      (thread.providerInstanceId === selected.instanceId && thread.model === selected.model)
    );
  }

  #schedule(ms: number) {
    if (this.#closed || this.#writing) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      void this.#poll();
    }, ms);
    this.#timer.unref();
  }

  async #poll() {
    const reading = new AbortController();
    const { signal } = reading;
    this.#reading = reading;
    let ms = this.#options.pollMs ?? 1_500;
    try {
      const page = await this.#read(signal, { afterPosition: this.#run.afterPosition ?? -1 });
      signal.throwIfAborted();
      const { thread } = page;
      if (!this.#owns(thread)) {
        this.#unavailable("A different turn owns this T3 Code thread. Check it in T3 Code.");
        return;
      }
      const turn = page.recentRuns.find((run) => run.runId === this.#run.runId);
      this.#showModel(turn?.executedModel ?? turn?.model ?? thread.model);
      const previous = this.#run.afterPosition ?? -1;
      await this.#messages(page, signal);
      signal.throwIfAborted();
      if (page.hasMore && !this.#partial) {
        if (
          page.nextPosition === null ||
          page.nextPosition <= previous ||
          this.#run.afterPosition !== page.nextPosition
        )
          throw new Error("T3 Code returned an invalid message cursor.");
        ms = 0;
        return;
      }
      if (thread.status === "failed") {
        this.#dropQueue();
        this.#emit({ type: "exit", error: "The turn failed. Open T3 Code for details." });
        await this.disconnect();
        return;
      }
      const pending = await this.#pending(thread, signal);
      signal.throwIfAborted();
      if (pending) {
        this.#report("blocked");
        return;
      }
      if (busy(thread)) {
        this.#report("working");
        return;
      }
      if (thread.status !== "completed" || !this.#sameModel(thread)) this.#dropQueue();
      if (this.#queued.length && this.#input.canFollowUp?.() === false) this.#dropQueue();
      const next = this.#queued.shift();
      if (next !== undefined) {
        // A server-side queue could run after the task changed owners. Reuse prompt's
        // final ownership and idle checks after fetching potentially long text pages.
        this.#reading = undefined;
        await this.prompt(next);
        return;
      }
      this.#report("idle");
      ms = this.#options.pollMs ?? 6_000;
    } catch (error) {
      if (signal.aborted || this.#closed) return;
      this.#dropQueue();
      if (error instanceof FctryError) {
        this.#emit({ type: "exit", error: error.message });
        await this.disconnect();
        return;
      }
      this.#verified = false;
      this.#unavailable("Cannot confirm T3 Code status. Reconnecting without sending a message.");
      ms = this.#options.pollMs ?? 5_000;
    } finally {
      if (this.#reading === reading) {
        this.#reading = undefined;
        this.#schedule(ms);
      }
    }
  }

  #assistant(item: ThreadItem) {
    return (
      item.runId === this.#run.runId &&
      item.type === "assistant_message" &&
      (item.createdBy == null || item.createdBy === "agent") &&
      (!item.visibility || item.visibility === "local") &&
      (!item.senderThreadId || item.senderThreadId === this.sessionId) &&
      (!item.sourceThreadId || item.sourceThreadId === this.sessionId)
    );
  }

  /** Publish a complete page with its cursor. A failed text continuation must not replay
   * messages that were already printed from the first part of the same page. */
  async #messages(page: ThreadPage, signal: AbortSignal) {
    let cursor = this.#run.afterPosition ?? -1;
    let partial = this.#partial;
    const logs: { text: string; kind: "message" | "status" }[] = [];
    for (const item of page.items) {
      if (item.position <= cursor) continue;
      if (this.#assistant(item)) {
        let text = item.text ?? "";
        let offset = item.textTruncated ? item.nextTextOffset : null;
        let truncated = !!item.textTruncated;
        // A server can cap the size of a page below maxCharsPerItem. Bound both the
        // number of reads and the total size of an individual streamed message.
        for (let i = 0; offset != null && i < 16 && text.length < 256_000; i++) {
          const part = await this.#read(signal, { itemId: item.itemId, textOffset: offset });
          signal.throwIfAborted();
          if (!this.#owns(part.thread)) throw new Error("The T3 Code turn changed while reading.");
          const more = part.items.find(
            (other) => other.itemId === item.itemId && this.#assistant(other),
          );
          if (!more?.text || (more.nextTextOffset != null && more.nextTextOffset <= offset)) break;
          text += more.text;
          truncated = !!more.textTruncated;
          offset = more.textTruncated ? more.nextTextOffset : null;
        }
        const previous = partial?.id === item.itemId ? partial.text : "";
        const delta = text.startsWith(previous) ? text.slice(previous.length) : text;
        if (delta) logs.push({ text: delta, kind: "message" });
        if (busy(page.thread) && ["pending", "running", "waiting"].includes(item.status ?? "")) {
          partial = { id: item.itemId, text };
          break;
        }
        if (truncated)
          logs.push({ text: "Open T3 Code to read the rest of the response.", kind: "status" });
        partial = undefined;
      }
      cursor = item.position;
    }
    this.#partial = partial;
    for (const log of logs) this.#log(log.text, log.kind);
    if (cursor > (this.#run.afterPosition ?? -1))
      this.#bind({ ...this.#run, afterPosition: cursor });
  }

  async #pending(thread: Thread, signal: AbortSignal) {
    let ids = thread.pendingRequestCount ? (thread.pendingQuestionRequestIds ?? []) : [];
    if (thread.pendingRequestCount > 0 && !ids.length) {
      const list = await call(this.#client, signal, "t3_pending_request", {
        action: "list",
        threadId: this.sessionId,
      });
      if (!("requestIds" in list)) throw new Error("T3 Code did not list its questions.");
      ids = list.requestIds;
    }
    const approval = thread.pendingRequestCount > ids.length;
    const requestId = ids[0];
    let question = this.#run.question;
    if (requestId === undefined) question = undefined;
    else if (question?.requestId !== requestId) {
      const read = await call(this.#client, signal, "t3_pending_request", {
        action: "read",
        threadId: this.sessionId,
        requestId,
      });
      if (!("questions" in read) || read.requestId !== requestId)
        throw new Error("The T3 Code question changed.");
      question = read;
    }
    signal.throwIfAborted();
    if (question !== this.#run.question || approval !== !!this.#run.approval)
      this.#bind({ ...this.#run, question, approval });
    return approval || question !== undefined;
  }

  // A read begun before this write must never restore the old state or question afterwards.
  async #write(action: (signal: AbortSignal) => Promise<void>) {
    if (this.#closed) throw new Error("The T3 Code connection is closed.");
    if (this.#writing) throw new Error("A T3 Code request is already in progress.");
    clearTimeout(this.#timer);
    this.#reading?.abort();
    this.#reading = undefined;
    this.#writing = action(this.#lifetime.signal);
    try {
      await this.#writing;
    } finally {
      this.#writing = undefined;
      this.#schedule(0);
    }
  }

  async #post(message: string, mode: "queue" | "steer", signal: AbortSignal) {
    const sent = await call(this.#client, signal, "t3_thread_send", {
      threadId: this.sessionId,
      clientRequestId: randomUUID(),
      mode,
      message,
    }).catch(() => undefined);
    signal.throwIfAborted();
    if (
      sent?.threadId !== this.sessionId ||
      (sent.delivery === "steered" && sent.runId !== this.#run.runId)
    ) {
      const error = "T3 Code did not confirm delivery. Check the thread before resending.";
      this.#unavailable(error);
      throw new Error(error);
    }
    if (sent.runId !== this.#run.runId) this.#partial = undefined;
    this.#bind({
      ...this.#run,
      runId: sent.runId,
      question: undefined,
      approval: false,
      link: threadLink(sent.link, this.sessionId) ?? this.#run.link,
    });
    if (sent.delivery === "queued") this.#log("T3 Code queued the message for a later turn.");
    this.#report("working");
  }

  async #target(signal: AbortSignal) {
    const { thread } = await this.#read(signal, { limit: 1 }).catch((error: unknown) => {
      if (!signal.aborted) this.#dropQueue();
      throw error;
    });
    if (!this.#owns(thread) || this.#input.canFollowUp?.() === false)
      throw new Error("The task or T3 Code turn changed. Check the current owner.");
    if (!this.#sameModel(thread))
      throw new Error("The T3 Code model changed. Check the original thread before sending.");
    return thread;
  }

  prompt(message: string) {
    return this.#write(async (signal) => {
      if (busy(await this.#target(signal))) throw new Error("The T3 Code thread is busy.");
      await this.#post(message, "queue", signal);
    });
  }

  steer(message: string) {
    return this.#write(async (signal) => {
      const thread = await this.#target(signal);
      if (!thread.activeRunId || thread.pendingRequestCount)
        throw new Error("The turn cannot be steered. Check the current request in T3 Code.");
      await this.#post(message, "steer", signal);
    });
  }

  followUp(message: string) {
    return this.#write(async (signal) => {
      const thread = await this.#target(signal);
      if (!thread.activeRunId || thread.pendingRequestCount)
        throw new Error("T3 Code is not working on this turn.");
      this.#queued.push(message);
      this.#log("Queued locally until the T3 Code turn finishes.");
    });
  }

  answer(requestId: string, answers: Record<string, string | string[]>) {
    return this.#write(async (signal) => {
      const question = this.#run.question;
      if (question?.requestId !== requestId)
        throw new Error("This T3 Code question is no longer available.");
      validateAnswers(question.questions, answers);
      const thread = await this.#target(signal);
      if (
        !(await this.#pending(thread, signal)) ||
        this.#run.question !== question ||
        this.#input.canFollowUp?.() === false
      )
        throw new Error("This T3 Code question is no longer available.");
      const result = await call(this.#client, signal, "t3_pending_request", {
        action: "respond",
        threadId: this.sessionId,
        requestId,
        answers,
      }).catch(() => undefined);
      signal.throwIfAborted();
      if (!result || !("sequence" in result)) {
        const error = "T3 Code did not confirm the answer. Check the question before resending.";
        this.#unavailable(error);
        throw new Error(error);
      }
      this.#bind({ ...this.#run, question: undefined });
      this.#report(this.#run.approval ? "blocked" : "working");
    });
  }

  interrupt() {
    return this.#write(async (signal) => {
      this.#dropQueue();
      const { thread } = await this.#read(signal, { limit: 1 });
      const { threadId, runId } = this.#run;
      // A user can queue a separate turn while ours is running, or vice versa. T3 can
      // cancel one queued run by ID without touching the other run or its dependants.
      if (!runId || (thread.activeRunId !== runId && thread.latestRunId !== runId) || !busy(thread))
        return;
      const result = await call(this.#client, signal, "t3_thread_interrupt", {
        threadId,
        runId,
        clientRequestId: randomUUID(),
      });
      if (result.threadId !== threadId || result.runId !== runId)
        throw new Error("T3 Code could not confirm the requested interruption.");
      if (result.status === "interrupt_requested") {
        const waited = await call(this.#client, signal, "t3_thread_wait", {
          threadId,
          runId,
          timeoutMs: 10_000,
        });
        if (
          waited.threadId !== threadId ||
          waited.runId !== runId ||
          waited.timedOut ||
          !ended(waited.status)
        )
          throw new Error(
            "T3 Code has not confirmed the end of the turn. Check it before starting more work.",
          );
      }
      if (waitingForTask(thread, runId)) {
        const after = await this.#read(signal, { limit: 1 });
        if (waitingForTask(after.thread, runId))
          throw new Error(
            "Background work is still running. Check the delegated tasks in T3 Code.",
          );
      }
    });
  }

  async stop() {
    if (this.#closed) return this.#closed;
    if (this.#writing) await this.#writing.catch(() => undefined);
    await this.interrupt();
    await this.disconnect();
  }

  #aborted = () => {
    void this.disconnect();
  };

  disconnect() {
    if (!this.#closed) {
      this.#input.signal.removeEventListener("abort", this.#aborted);
      clearTimeout(this.#timer);
      this.#reading?.abort();
      this.#lifetime.abort();
      this.#queued = [];
      this.#closed = this.#client.close().catch(() => undefined);
    }
    return this.#closed;
  }
}

export function t3Runtime(options: T3RuntimeOptions): AgentRuntime {
  return {
    id: "t3",
    async start(input, emit) {
      const handle = new T3Connection(options, input, emit);
      try {
        await handle.open();
        return handle;
      } catch (error) {
        await handle.disconnect();
        throw error;
      }
    },
  };
}
