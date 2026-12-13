import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { Emit, RuntimeEvent, RuntimeStart } from "../runtime.ts";

/**
 * The child-process plumbing the headless runtimes share: a program started without a shell, its
 * stdout read as strict LF-delimited JSON records and its stdin written with backpressure.
 */

/** How long a handshake or control request may take before the runtime gives up on it. */
export const REQUEST_MS = 60_000;
/** How long an interrupted turn may take to end. */
export const INTERRUPT_MS = 15_000;
/**
 * Each step of a shutdown: stdin closed, then SIGTERM, then SIGKILL, then the pipes released. Also
 * how long the pipes of a child that exited may stay open before fctry stops reading them.
 */
export const STOP_STEP_MS = 2_000;

/** A record longer than this is dropped as malformed rather than buffered without bound. */
const MAX_LINE = 32 * 1024 * 1024;
/** The end of stderr kept to explain an exit. */
const STDERR_TAIL = 2_000;
/** Streamed text without a line break is logged once it waits this long. */
const TEXT_FLUSH_MS = 750;
const POSIX = process.platform !== "win32";

export interface ChildExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface StdioHandlers {
  record: (value: unknown) => void;
  /** A line that is not JSON. The line itself is not passed on: it may hold anything. */
  malformed: () => void;
}

export interface StdioChild {
  /** Writes one JSON record and resolves once the pipe accepted it. */
  send: (record: unknown) => Promise<void>;
  /**
   * Settles once the child has exited and its stdout is drained, or {@link STOP_STEP_MS} after it
   * exited when something it started still holds its pipes open.
   */
  readonly exited: Promise<ChildExit>;
  readonly hasExited: () => boolean;
  /**
   * Closes stdin, then signals the process group until the child is gone and releases its pipes.
   * Bounded: settles within five {@link STOP_STEP_MS} steps whatever the child does.
   */
  stop: () => Promise<ChildExit>;
  /** The end of what the child wrote on stderr, for an error message. */
  readonly stderr: () => string;
}

/** The environment of an agent: the daemon's, marked as an agent's on the given home and task. */
export function agentEnv(input: Pick<RuntimeStart, "home" | "taskId">): NodeJS.ProcessEnv {
  return {
    ...process.env,
    FCTRY_ACTOR: "agent",
    FCTRY_HOME: input.home,
    FCTRY_TASK: input.taskId,
  };
}

/** `program` as an absolute path through PATH, or unchanged when it is not found there. */
export function resolveProgram(program: string, path = process.env.PATH ?? ""): string {
  if (isAbsolute(program) || program.includes("/")) return program;
  for (const dir of path.split(delimiter)) {
    if (dir === "") continue;
    const candidate = join(dir, program);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // not in this directory
    }
  }
  return program;
}

/**
 * Starts `command` without a shell and resolves once it runs. Rejects when it cannot start (not
 * found, not executable), with the child already gone.
 */
export async function spawnStdio(
  command: readonly [string, ...string[]],
  cwd: string,
  env: NodeJS.ProcessEnv,
  handlers: StdioHandlers,
): Promise<StdioChild> {
  const [program, ...args] = command;
  const child: ChildProcessWithoutNullStreams = spawn(program, args, {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
    // Its own process group, so a shutdown also reaches the processes the agent started.
    detached: POSIX,
    windowsHide: true,
  });

  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-STDERR_TAIL);
  });

  const decoder = new StringDecoder("utf8");
  let buffer = "";
  let dropping = false;
  const line = (text: string) => {
    const record = text.endsWith("\r") ? text.slice(0, -1) : text;
    if (record.trim() === "") return;
    let value: unknown;
    try {
      value = JSON.parse(record);
    } catch {
      handlers.malformed();
      return;
    }
    handlers.record(value);
  };
  child.stdout.on("data", (chunk: Buffer) => {
    const text = decoder.write(chunk);
    // Split on LF only: U+2028 and U+2029 are valid inside a JSON string.
    let start = 0;
    let end = text.indexOf("\n");
    while (end !== -1) {
      if (dropping) dropping = false;
      else line(buffer + text.slice(start, end));
      buffer = "";
      start = end + 1;
      end = text.indexOf("\n", start);
    }
    if (dropping) return;
    buffer += text.slice(start);
    if (buffer.length > MAX_LINE) {
      buffer = "";
      dropping = true;
      handlers.malformed();
    }
  });

  /** The child is gone and its output read (or given up on): `exit` settled. */
  let exited = false;
  /** How the process ended, once it did; its pipes may still be open. */
  let ended: ChildExit | null = null;
  let release: NodeJS.Timeout | undefined;
  const closed = Promise.withResolvers<ChildExit>();
  const finish = (result: ChildExit) => {
    if (exited) return;
    exited = true;
    clearTimeout(release);
    const rest = buffer + decoder.end();
    buffer = "";
    if (!dropping && rest !== "") line(rest);
    closed.resolve(result);
  };
  const exit = closed.promise;
  const gone = Promise.withResolvers<undefined>();
  child.once("close", (code, signal) => {
    finish({ code, signal });
  });

  // A write after the child closed its stdin fails with EPIPE; `send` reports it instead.
  child.stdin.on("error", () => undefined);

  const started = Promise.withResolvers<undefined>();
  child.once("spawn", () => {
    started.resolve(undefined);
  });
  // Kept for the child's lifetime: a later `error` (a failed signal) must not crash the daemon.
  child.on("error", (error: NodeJS.ErrnoException) => {
    if (child.pid !== undefined) return;
    exited = true;
    gone.resolve(undefined);
    started.reject(
      new Error(
        error.code === "ENOENT"
          ? `${program} was not found; install it or set its command in the agent settings`
          : `${program} could not start: ${error.message}`,
      ),
    );
  });
  await started.promise;

  const signal = (name: NodeJS.Signals, evenAfterExit = false) => {
    if ((ended !== null && !evenAfterExit) || child.pid === undefined) return;
    try {
      if (POSIX) process.kill(-child.pid, name);
      else child.kill(name);
    } catch {
      // already gone
    }
  };
  /**
   * Stops reading a gone child's pipes. What the agent started in its group goes with it; a process
   * outside the group that inherited the pipes no longer keeps `exit` from settling.
   */
  const releasePipes = () => {
    if (exited) return;
    if (POSIX) signal("SIGKILL", true);
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
  };
  child.once("exit", (code, signal) => {
    ended = { code, signal };
    gone.resolve(undefined);
    if (exited) return;
    release = setTimeout(releasePipes, STOP_STEP_MS);
    release.unref();
  });
  const within = (promise: Promise<unknown>, ms: number) =>
    Promise.race([promise.then(() => true), sleep(ms).then(() => false)]);

  let stopping: Promise<ChildExit> | null = null;
  return {
    send: (record) => {
      const written = Promise.withResolvers<undefined>();
      const lost = new Error(`${program} is no longer running`);
      if (exited || ended !== null || child.stdin.destroyed || !child.stdin.writable) {
        written.reject(lost);
      } else {
        // The callback runs once the pipe took the record, so a full pipe holds the caller back.
        // A released pipe fails a write still waiting, so no caller waits past the child.
        child.stdin.write(`${JSON.stringify(record)}\n`, (error) => {
          if (error) written.reject(lost);
          else written.resolve(undefined);
        });
      }
      return written.promise;
    },
    exited: exit,
    hasExited: () => exited,
    stderr: () => stderr.trim(),
    stop: () => {
      stopping ??= (async () => {
        child.stdin.end();
        if (!(await within(gone.promise, STOP_STEP_MS))) {
          signal("SIGTERM");
          if (!(await within(gone.promise, STOP_STEP_MS))) {
            signal("SIGKILL");
            await within(gone.promise, STOP_STEP_MS);
          }
        }
        // The group may outlive the child; nothing an agent started is left behind.
        if (POSIX) signal("SIGKILL", true);
        if (!(await within(exit, STOP_STEP_MS))) {
          releasePipes();
          // Only a process that survived SIGKILL gets here; stop does not wait on it forever.
          if (!(await within(exit, STOP_STEP_MS))) {
            finish(ended ?? { code: null, signal: "SIGKILL" });
          }
        }
        return exit;
      })();
      return stopping;
    },
  };
}

/** Why a child ended, with the end of its stderr. */
export function exitMessage(name: string, exit: ChildExit, stderr: string): string {
  const how =
    exit.signal !== null ? `was killed by ${exit.signal}` : `exited with code ${String(exit.code)}`;
  const tail = stderr.split("\n").slice(-3).join("\n").trim();
  return tail === "" ? `${name} ${how}` : `${name} ${how}: ${tail.slice(-500)}`;
}

export function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  setTimeout(() => {
    resolve(undefined);
  }, ms).unref();
  return promise;
}

/** `promise`, or a rejection with `message` once `ms` passed. */
export function deadline<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    late.reject(new Error(message));
  }, ms);
  timer.unref();
  return Promise.race([promise, late.promise]).finally(() => {
    clearTimeout(timer);
  });
}

/**
 * Runs a runtime's startup against `signal`: rejects once it aborts, and an abort or failure stops
 * the child before the error reaches the caller, so no process outlives a failed start.
 */
export async function startup<T>(
  signal: AbortSignal,
  child: StdioChild,
  work: Promise<T>,
): Promise<T> {
  const cancelled = Promise.withResolvers<never>();
  const abort = () => {
    cancelled.reject(
      signal.reason instanceof Error ? signal.reason : new Error("The agent start was cancelled"),
    );
  };
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([work, cancelled.promise]);
  } catch (error) {
    work.catch(() => undefined);
    await child.stop();
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/**
 * Gates a runtime's events: nothing reaches the manager after an intentional stop began.
 */
export class Outlet {
  #emit: Emit;
  #open = true;
  constructor(emit: Emit) {
    this.#emit = emit;
  }
  get open(): boolean {
    return this.#open;
  }
  emit(event: RuntimeEvent): void {
    if (this.#open) this.#emit(event);
  }
  close(): void {
    this.#open = false;
  }
}

/**
 * Streamed assistant text, logged by line: complete lines at once, a trailing partial line once it
 * waited {@link TEXT_FLUSH_MS} or when something else is logged.
 */
export class TextStream {
  #text = "";
  #timer: NodeJS.Timeout | undefined;
  #log: (text: string) => void;
  constructor(log: (text: string) => void) {
    this.#log = log;
  }
  push(delta: string): void {
    this.#text += delta;
    const end = this.#text.lastIndexOf("\n");
    if (end !== -1) {
      this.#write(this.#text.slice(0, end));
      this.#text = this.#text.slice(end + 1);
    }
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#text !== "") {
      this.#timer = setTimeout(() => {
        this.flush();
      }, TEXT_FLUSH_MS);
      this.#timer.unref();
    }
  }
  flush(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const text = this.#text;
    this.#text = "";
    this.#write(text);
  }
  /** Drops what is buffered: the stream ended without anyone to read it. */
  discard(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#text = "";
  }
  #write(text: string): void {
    if (text.trim() !== "") this.#log(text.replace(/\s+$/, ""));
  }
}
