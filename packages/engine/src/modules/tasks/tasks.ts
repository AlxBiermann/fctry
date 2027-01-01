import {
  FctryError,
  INPUT_SCHEMAS,
  TASK_EVENTS_PAGE,
  agentStage,
  isHuman,
  resolveAgents,
  runtimeFor,
  stageOf,
  zodIssueLines,
} from "@fctry/core";
import type {
  Actor,
  Config,
  FactoryEvent,
  Process,
  Project,
  ResolvedAgents,
  Task,
  TaskInput,
  TaskSummary,
  Ticket,
} from "@fctry/core";
import {
  advance,
  cancelTask,
  defaultProcessRef,
  getProject,
  insertTask,
  load,
  overrideTask,
  registeredBaseRef,
  reopenTask,
  resolveTask,
  updateFields,
} from "../../flow.ts";
import type { Engine, Handler, TaskPatch } from "../../types.ts";
import { hostOf } from "../plugins/index.ts";
import { readConfig } from "./config.ts";
import { handle } from "./handle.ts";
import { taskDetail } from "./views.ts";

interface NewTask {
  process?: string | undefined;
  kind?: string | undefined;
  title: string;
  ticket?: Ticket | undefined;
  spec?: string | undefined;
  input?: TaskInput | undefined;
  priority?: number | undefined;
}

/** `input` checked against its process's schema; issues are prefixed with `path`. */
function checkInput(processRef: string, input: TaskInput | undefined, path: string): void {
  const schema = INPUT_SCHEMAS[processRef];
  if (input === undefined || schema === undefined) return;
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new FctryError(
      "invalid_input",
      zodIssueLines(parsed.error)
        .map((line) => `${path}.${line}`)
        .join("\n"),
    );
  }
}

/** Creates one task, or returns the one that already has its ticket. Inside a transaction. */
function createOne(
  engine: Engine,
  project: Project,
  fields: NewTask,
  actor: Actor,
  path: string,
): { id: string; existed: boolean } {
  const processRef = fields.process ?? defaultProcessRef(engine, project.id, fields.kind ?? "");
  const process = engine.processes.effective(project, processRef);
  if (fields.kind !== undefined && fields.kind !== process.kind) {
    throw new FctryError(
      "invalid_input",
      `${path}kind: ${fields.kind} does not match process ${processRef} (${process.kind})`,
    );
  }
  checkInput(processRef, fields.input, `${path}input`);
  const externalId = fields.ticket?.externalId;
  if (fields.ticket !== undefined && externalId !== undefined) {
    const existing = engine.store.tasks.findByTicket(project.id, fields.ticket.source, externalId);
    if (existing !== null) return { id: existing.id, existed: true };
  }
  const task = insertTask(
    engine,
    {
      project,
      processRef,
      process,
      title: fields.title,
      ticket: fields.ticket ?? null,
      spec: fields.spec ?? null,
      input: fields.input ?? null,
      priority: fields.priority ?? null,
      parentTaskId: null,
    },
    actor,
  );
  return { id: task.id, existed: false };
}

/** A task as `task.list` returns it: no spec Markdown, no ticket body. */
function summaries(engine: Engine, tasks: Task[], config: Config): TaskSummary[] {
  const processes = new Map<string, { process: Process; agents: ResolvedAgents } | null>();
  return tasks.map((task) => {
    const key = `${task.project_id}\0${task.process_id}`;
    let entry = processes.get(key);
    if (entry === undefined) {
      try {
        const project = getProject(engine, task.project_id);
        const process = engine.processes.effective(project, task.process_id);
        entry = {
          process,
          agents: resolveAgents(config.agents, project.settings.agents, task.process_id),
        };
      } catch (error) {
        // Keep tasks of disabled plugins visible, but do not offer to launch them.
        if (!(error instanceof FctryError && error.code === "not_found")) throw error;
        entry = null;
      }
      processes.set(key, entry);
    }
    const current = entry && stageOf(entry.process, task.stage);
    const stage = entry && agentStage(entry.process, task);
    const agentRole = stage && (stage.role ?? "worker");
    const { ticket, ...row }: Omit<Task, "spec_md"> & { spec_md?: string | null } = task;
    delete row.spec_md;
    const head: (Omit<Ticket, "body"> & { body?: string }) | null = ticket && { ...ticket };
    if (head) delete head.body;
    return Object.assign(row, {
      ticket: head,
      stageDriver: current?.driver ?? null,
      stageTitle: current?.title,
      agentRole,
      agentRuntime:
        entry &&
        agentRole &&
        (runtimeFor(
          entry.agents,
          agentRole,
          config.herdr.enabled,
          hostOf(engine).activeRuntimes(task.project_id),
        )?.kind ??
          null),
    });
  });
}

/** Waits for events of a task after `since`; an empty list at the timeout. */
function waitForEvents(
  engine: Engine,
  taskId: string,
  since: number,
  timeoutMs: number,
): Promise<FactoryEvent[]> {
  const ready = engine.store.events.listByTask(taskId, since);
  if (ready.length > 0 || timeoutMs === 0) return Promise.resolve(ready);
  const { promise, resolve } = Promise.withResolvers<FactoryEvent[]>();
  const finish = () => {
    clearTimeout(timer);
    unsubscribe();
    resolve(engine.store.events.listByTask(taskId, since));
  };
  const timer = setTimeout(finish, timeoutMs);
  const unsubscribe = engine.subscribe((event) => {
    if (event.taskId === taskId && event.id > since) finish();
  });
  return promise;
}

export const taskHandlers: [string, Handler][] = [
  handle("task.create", ({ project, ...fields }, { engine, actor }) =>
    engine.store.transaction(() =>
      createOne(engine, getProject(engine, project), fields, actor, ""),
    ),
  ),
  handle("task.import", ({ project, tasks }, { engine, actor }) =>
    engine.store.transaction(() => {
      const owner = getProject(engine, project);
      return tasks.map((fields, index) =>
        createOne(engine, owner, fields, actor, `tasks.${String(index)}.`),
      );
    }),
  ),
  handle("task.list", async (input, { engine }) => {
    const config = await readConfig(engine.home);
    return summaries(
      engine,
      engine.store.tasks.list({
        ...(input.project === undefined ? {} : { projectId: input.project }),
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        ...(input.process === undefined ? {} : { processId: input.process }),
        ...(input.stage === undefined ? {} : { stage: input.stage }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      }),
      config,
    );
  }),
  handle("task.get", ({ id }, { engine }) => taskDetail(engine, id)),
  handle("task.events", ({ id, before, limit }, { engine }) => {
    load(engine, id);
    const size = limit ?? TASK_EVENTS_PAGE;
    // One more than the page says whether older events exist.
    const events = engine.store.events.pageByTask(id, size + 1, before);
    return { events: events.slice(0, size), hasMore: events.length > size };
  }),
  handle("task.advance", ({ id, to }, { engine, actor }) => advance(engine, id, to, actor)),
  handle("task.wait", async ({ id, sinceEvent, timeoutMs }, { engine }) => {
    load(engine, id);
    return { events: await waitForEvents(engine, id, sinceEvent, timeoutMs) };
  }),
  handle("task.update", async (input, { engine, actor }) => {
    const human = isHuman(actor);
    const before = load(engine, input.id);
    // The base is what the gate measures against: no agent chooses it.
    if (!human && input.worktree?.baseRef !== undefined) {
      throw new FctryError(
        "forbidden_actor",
        "fctry measures a task's change against the default branch (a pull request's base for a review); only a human sets another base ref, with fctry task update.",
      );
    }
    // A worktree an agent registers itself gets the base fctry chooses, as one fctry creates.
    const registers = !human && input.worktree?.path !== undefined;
    const base = registers ? await registeredBaseRef(before.task, before.project) : undefined;
    return engine.store.transaction(() => {
      const { task } = load(engine, input.id);
      checkInput(task.process_id, input.input, "input");
      const patch: TaskPatch = {};
      if (input.title !== undefined) patch.title = input.title;
      if (input.priority !== undefined) patch.priority = input.priority;
      if (input.ticket !== undefined) patch.ticket = input.ticket;
      if (input.input !== undefined) patch.input = input.input;
      if (input.worktree?.path !== undefined) patch.worktree_path = input.worktree.path;
      if (input.worktree?.branch !== undefined) patch.branch = input.worktree.branch;
      if (input.worktree?.baseRef !== undefined) patch.base_ref = input.worktree.baseRef;
      // An agent registers the worktree it made itself once, while none is recorded; changing a
      // recorded one is a human's step.
      const movesWorktree =
        (patch.worktree_path !== undefined && patch.worktree_path !== task.worktree_path) ||
        (patch.branch !== undefined && patch.branch !== task.branch);
      if (movesWorktree && task.worktree_path !== null && !human) {
        throw new FctryError(
          "forbidden_actor",
          `${task.id} has its worktree recorded; only a human changes its path, branch or base ref, with fctry task update.`,
        );
      }
      if (base !== undefined && task.worktree_path === null) patch.base_ref = base;
      return updateFields(engine, task, patch, "update", actor);
    });
  }),
  handle("task.note", ({ id, text }, { engine, actor }) => {
    const { task } = load(engine, id);
    return engine.emit({
      projectId: task.project_id,
      taskId: task.id,
      type: "task.note",
      actor,
      data: { text },
    });
  }),
  handle("task.resolve", ({ id, action, note }, { engine, actor }) =>
    resolveTask(engine, id, action, note ?? null, actor),
  ),
  handle("task.override", (input, { engine, actor }) => overrideTask(engine, input, actor)),
  handle("task.cancel", ({ id, note }, { engine, actor }) =>
    cancelTask(engine, id, note === undefined || note.trim() === "" ? null : note, actor),
  ),
  handle("task.reopen", ({ id }, { engine, actor }) => reopenTask(engine, id, actor)),
];
