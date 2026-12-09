import { spawn, type ChildProcess } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { GATE_ENV, SCRUBBED_ENV_KEYS, SCRUBBED_ENV_PATTERN } from "@fctry/core";

/** The environment of a gate check or command proof: the daemon's, scrubbed, plus `GATE_ENV`. */
export function gateEnv(taskId: string): Record<string, string> {
  const scrubbed: ReadonlySet<string> = new Set(SCRUBBED_ENV_KEYS);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || scrubbed.has(key) || SCRUBBED_ENV_PATTERN.test(key)) continue;
    env[key] = value;
  }
  return { ...env, ...GATE_ENV, FCTRY_TASK: taskId };
}

/** Output text as display lines: ANSI stripped, CRLF folded, no trailing empty line. */
export function outputLines(text: string): string[] {
  const lines = stripVTControlCharacters(text).split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** Keeps the last `max` lines of a stream without holding all of it. */
export class LineTail {
  private text = "";
  private readonly max: number;

  constructor(max: number) {
    this.max = max;
  }

  push(chunk: string): void {
    this.text += chunk;
    // Trim only once the buffer is large, so a chatty check costs one split per megabyte.
    if (this.text.length > 1 << 20)
      this.text = this.text
        .split("\n")
        .slice(-this.max - 1)
        .join("\n");
  }

  lines(): string[] {
    return outputLines(this.text).slice(-this.max);
  }
}

export interface ShellOptions {
  cwd: string;
  env: Record<string, string>;
  /** Epoch ms after which the command's process group is killed. */
  deadline: number;
  /** Live children, so the module's `stop()` can kill them. */
  children: Set<ChildProcess>;
  onOutput(chunk: string): void;
}

export interface ShellResult {
  /** Null when the command was killed or could not start. */
  code: number | null;
  timedOut: boolean;
}

/** Kills a check's whole process group (the shell and everything it started). */
export function killGroup(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

/** Runs `command` through the shell with stdout and stderr interleaved into `onOutput`. */
export function runShell(command: string, opts: ShellOptions): Promise<ShellResult> {
  // Executor form: the package's TypeScript lib predates `Promise.withResolvers`.
  return new Promise((resolve) => {
    const child = spawn(command, {
      shell: true,
      cwd: opts.cwd,
      env: opts.env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    opts.children.add(child);
    let timedOut = false;
    const timer = setTimeout(
      () => {
        timedOut = true;
        killGroup(child);
      },
      Math.max(0, opts.deadline - Date.now()),
    );
    const onOutput = (chunk: string): void => {
      opts.onOutput(chunk);
    };
    child.stdout.setEncoding("utf8").on("data", onOutput);
    child.stderr.setEncoding("utf8").on("data", onOutput);
    let settled = false;
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.children.delete(child);
      resolve({ code: timedOut ? null : code, timedOut });
    };
    child.on("error", (error) => {
      onOutput(`${error.message}\n`);
      finish(null);
    });
    child.on("close", (code) => {
      finish(code);
    });
  });
}
