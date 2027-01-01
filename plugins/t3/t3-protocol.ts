import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { FctryError, t3QuestionSchema, type T3Question } from "@fctry/core";
import { z } from "zod";
import type { T3Client } from "./client.ts";

/**
 * Subset of T3 Code's external MCP contract (packages/contracts/src/orchestratorMcp.ts).
 * The transport has already unwrapped structuredContent. Ignore additional fields, never
 * store a raw reply or include it in a diagnostic.
 */
const id = z.string().min(1);
const terminal = ["completed", "interrupted", "failed", "cancelled", "rolled_back"] as const;
const status = z.enum(["preparing", "queued", "starting", "running", "waiting", ...terminal]);
const position = z.int().nonnegative();
export const t3Tools = {
  t3_project_list: z.object({
    projects: z.array(
      z.object({
        id,
        workspaceRoot: id,
        defaultModelSelection: z.object({ instanceId: id, model: id }).nullish(),
        archivedAt: z.string().nullish(),
        deletedAt: z.string().nullish(),
      }),
    ),
    nextCursor: position.nullable(),
  }),
  t3_thread_launch: z.object({
    projectId: id,
    threadId: id,
    runId: id.nullable(),
    status: status.nullable(),
    link: z.string().optional(),
    modelSelection: z.object({ model: id }).optional(),
  }),
  t3_thread_list: z.object({
    threads: z.array(
      z.object({
        projectId: id,
        threadId: id,
        latestRunId: id.nullable(),
        status: z.enum(["idle", ...status.options]),
        link: z.string().optional(),
      }),
    ),
  }),
  t3_thread_read: z.object({
    thread: z.object({
      threadId: id,
      projectId: id,
      link: z.string().optional(),
      status: z.enum(["idle", ...status.options]),
      latestRunId: id.nullable(),
      activeRunId: id.nullable(),
      runCount: position.optional(),
      runtimeMode: id,
      worktreePath: id.nullable(),
      archived: z.boolean().optional(),
      movedTo: z.unknown().optional(),
      readOnly: z.boolean().optional(),
      parentThreadId: id.nullish(),
      delegatedFrom: z.unknown().optional(),
      model: id.optional(),
      providerInstanceId: id.optional(),
      pendingRequestCount: position,
      pendingQuestionRequestIds: z.array(id).optional(),
      pendingBackgroundTasks: z
        .array(z.object({ kind: id, runId: id.optional(), awaited: z.boolean().optional() }))
        .optional(),
      blockedOnThreadWait: z.boolean().optional(),
    }),
    items: z.array(
      z.object({
        itemId: id,
        runId: id.nullable(),
        position,
        type: id,
        createdBy: id.nullish(),
        senderThreadId: id.optional(),
        sourceThreadId: id.optional(),
        visibility: id.optional(),
        status: id.optional(),
        text: z.string().nullish(),
        textTruncated: z.boolean().optional(),
        nextTextOffset: position.nullish(),
      }),
    ),
    recentRuns: z.array(
      z.object({
        runId: id,
        status,
        model: id.optional(),
        executedModel: z.string().nullish(),
      }),
    ),
    hasMore: z.boolean(),
    nextPosition: position.nullable(),
  }),
  t3_thread_send: z.object({
    threadId: id,
    runId: id,
    status,
    delivery: z.enum(["started", "steered", "queued", "restarted"]),
    link: z.string().optional(),
  }),
  t3_thread_wait: z.object({
    threadId: id,
    runId: id.nullable(),
    status: z.enum(["idle", ...status.options]),
    timedOut: z.boolean(),
    resultRun: z.object({ runId: id, status }).optional(),
  }),
  t3_thread_interrupt: z.object({
    threadId: id,
    runId: id.nullable(),
    status: z.enum(["interrupt_requested", "no_active_run", ...terminal]),
  }),
  t3_pending_request: z.union([
    z.object({ requestIds: z.array(id) }),
    z.object({ requestId: id, questions: z.array(t3QuestionSchema).min(1) }),
    z.object({ sequence: position }),
  ]),
};
type Tool = keyof typeof t3Tools;
type Result<T extends Tool> = z.output<(typeof t3Tools)[T]>;
export type ThreadPage = Result<"t3_thread_read">;
export type Thread = ThreadPage["thread"];
export type ThreadItem = ThreadPage["items"][number];
export type T3Project = Pick<
  Result<"t3_project_list">["projects"][number],
  "id" | "workspaceRoot" | "defaultModelSelection"
>;

/** Ignore an in-flight reply superseded by a prompt, interruption or disconnect. */
export async function call<T extends Tool>(
  client: T3Client,
  signal: AbortSignal,
  name: T,
  args: Record<string, unknown>,
): Promise<Result<T>> {
  signal.throwIfAborted();
  const raw = await client.call(name, args, signal);
  signal.throwIfAborted();
  const result = t3Tools[name].safeParse(raw);
  if (!result.success) throw new Error(`T3 Code returned an invalid ${name} result.`);
  // The checked schema and the result type are both selected by the same tool name.
  return result.data as Result<T>;
}

export function canonical(path: string): string | null {
  if (!isAbsolute(path)) return null;
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

export async function listT3Projects(
  client: T3Client,
  signal: AbortSignal = new AbortController().signal,
): Promise<T3Project[]> {
  const projects = new Map<string, T3Project>();
  let cursor = 0;
  for (;;) {
    const page = await call(client, signal, "t3_project_list", { cursor, limit: 100 });
    for (const project of page.projects) {
      if (project.archivedAt || project.deletedAt) continue;
      const { id, workspaceRoot, defaultModelSelection } = project;
      projects.set(id, { id, workspaceRoot, defaultModelSelection });
    }
    if (page.nextCursor === null) break;
    if (page.nextCursor <= cursor) throw new Error("T3 Code returned a repeated project page.");
    cursor = page.nextCursor;
  }
  return [...projects.values()];
}

/** Only a registered, unambiguous checkout is safe. Never create a project or guess by title. */
export async function findProject(client: T3Client, signal: AbortSignal, root: string) {
  const projects = await listT3Projects(client, signal);
  const [project, ...others] = projects.filter((p) => canonical(p.workspaceRoot) === root);
  if (!project || others.length > 0)
    throw new FctryError("conflict", "Open this repository as a single active project in T3 Code.");
  return project;
}

/** A link is display-only. The T3 client never follows it. */
export function threadLink(link: string | undefined, threadId: string): string | undefined {
  if (!link || /[?#]/.test(link)) return undefined;
  try {
    const url = new URL(link);
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    const hosted = url.origin === "https://app.t3.codes";
    if (url.username || url.password || (!hosted && !(local && /^https?:$/.test(url.protocol))))
      return undefined;
    const path = url.pathname.split("/");
    if (hosted && (path.length !== 4 || path[1] !== "threads" || !path[2])) return undefined;
    return decodeURIComponent(path.at(-1) ?? "") === threadId ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function ended(status: Thread["status"]) {
  return terminal.some((s) => s === status);
}

/** T3 reports dev servers and monitors here even when the agent is free to move on. */
export function waitingForTask(thread: Thread, runId?: string) {
  return (
    thread.pendingBackgroundTasks?.some(
      (task) =>
        (!runId || !task.runId || task.runId === runId) &&
        (task.awaited === true || (task.kind !== "command" && task.kind !== "monitor")),
    ) ?? false
  );
}

export function busy(thread: Thread): boolean {
  return (
    thread.activeRunId !== null ||
    thread.pendingRequestCount > 0 ||
    waitingForTask(thread) ||
    thread.blockedOnThreadWait === true ||
    (thread.status !== "idle" && !ended(thread.status))
  );
}

/** Preserve exact provider values and validate the shape of the answers shown in the UI. */
export function validateAnswers(
  questions: T3Question[],
  answers: Record<string, string | string[]>,
) {
  const ids = new Set(questions.map((q) => q.id));
  if (ids.size !== questions.length || Object.keys(answers).some((key) => !ids.has(key)))
    throw new Error("The T3 Code questions changed. Read the current request before answering.");
  for (const question of questions) {
    const answer = Object.hasOwn(answers, question.id) ? answers[question.id] : undefined;
    const values = Array.isArray(answer) ? answer : [answer];
    if (
      question.required === false &&
      (answer === undefined || answer === "" || values.length === 0)
    )
      continue;
    const options = new Set(question.options.map((o) => o.value ?? o.label));
    if (
      !!question.multiSelect !== Array.isArray(answer) ||
      values.length < (question.minSelections ?? 1) ||
      new Set(values).size !== values.length ||
      values.some(
        (value) =>
          value === undefined ||
          (!options.has(value) && (question.allowCustomAnswer === false || !value.trim())),
      )
    )
      throw new Error("Choose a valid answer for each T3 Code question.");
  }
}
