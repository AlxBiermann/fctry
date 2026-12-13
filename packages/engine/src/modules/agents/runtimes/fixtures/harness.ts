import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentHandle, AgentRuntime, RuntimeEvent, RuntimeStart } from "../../runtime.ts";
import { sleep } from "../stdio.ts";

/** A runtime started against one of the scripted agents in this directory, and what it emitted. */
export interface Harness {
  dir: string;
  events: RuntimeEvent[];
  controller: AbortController;
  input: RuntimeStart;
  start: () => Promise<AgentHandle>;
  /** Every record the scripted agent received, in order. */
  received: () => Record<string, unknown>[];
  /** The scripted agent's process id, once it wrote it. */
  pid: () => number | null;
  /** The FCTRY_* variables the scripted agent saw. */
  env: () => unknown;
  logs: (kind?: string) => string[];
  states: () => string[];
  waitFor: (what: string, check: () => boolean, ms?: number) => Promise<void>;
  cleanup: () => Promise<void>;
}

export function harness(
  runtime: AgentRuntime,
  fixture: string,
  flags: string,
  overrides: Partial<RuntimeStart> = {},
): Harness {
  const dir = mkdtempSync(join(tmpdir(), `fctry-${runtime.id}-`));
  const trace = join(dir, "trace.jsonl");
  const events: RuntimeEvent[] = [];
  const controller = new AbortController();
  const handles: AgentHandle[] = [];
  const input: RuntimeStart = {
    command: [process.execPath, join(import.meta.dirname, fixture), flags, trace],
    cwd: dir,
    home: join(dir, "home"),
    taskId: "B-7",
    name: "fctry-b7-w",
    label: "B-7 Scripted agent",
    prompt: "hello",
    signal: controller.signal,
    ...overrides,
  };
  const lines = () =>
    existsSync(trace)
      ? readFileSync(trace, "utf8")
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => JSON.parse(line) as Record<string, unknown>)
      : [];
  return {
    dir,
    events,
    controller,
    input,
    start: async () => {
      const handle = await runtime.start(input, (event) => events.push(event));
      handles.push(handle);
      return handle;
    },
    received: () =>
      lines()
        .map((line) => line.in as Record<string, unknown> | undefined)
        .filter((entry) => entry !== undefined),
    pid: () => {
      const first = lines()[0];
      return typeof first?.pid === "number" ? first.pid : null;
    },
    env: () => lines()[0]?.env,
    logs: (kind) =>
      events.flatMap((e) =>
        e.type === "log" && (kind === undefined || e.kind === kind) ? [e.text] : [],
      ),
    states: () => events.flatMap((e) => (e.type === "state" ? [e.state] : [])),
    waitFor: async (what, check, ms = 5_000) => {
      const end = Date.now() + ms;
      while (!check()) {
        if (Date.now() > end) {
          throw new Error(`timed out waiting for ${what}; events: ${JSON.stringify(events)}`);
        }
        await sleep(10);
      }
    },
    cleanup: async () => {
      await Promise.all(handles.map((handle) => handle.stop()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function alive(pid: number | null): boolean {
  if (pid === null) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The JSON-RPC result or Pi record the client sent for `id`. */
export function sentFor(
  records: Record<string, unknown>[],
  id: unknown,
): Record<string, unknown>[] {
  return records.filter((record) => record.id === id && record.method === undefined);
}
