import { FctryError, MUST_RESOLVE } from "@fctry/core";
import type {
  Actor,
  Correction,
  CorrectionClassSummary,
  CorrectionReport,
  FactoryEvent,
  Task,
} from "@fctry/core";
import type { Engine, Handler } from "../../types.ts";
import { handle } from "../tasks/handle.ts";

export const UNCLASSIFIED = "unclassified";
export const DISMISSED = "dismissed";
export const IMPROVE_PROCESS = "core/improve";
/** The ticket source of the improve tasks the engine proposes; `externalId` is the class. */
export const IMPROVE_TICKET_SOURCE = "fctry:improve";

/** `unclassified` and `dismissed` are not classes a rule or an improve task can hold. */
function isReserved(cls: string): boolean {
  return cls === UNCLASSIFIED || cls === DISMISSED;
}

/** The rule that holds `cls`, null while there is none. */
function ruleOf(engine: Engine, cls: string): string | null {
  if (isReserved(cls)) return null;
  return (
    engine.store.corrections.list({ class: cls }).find((row) => row.rule !== null)?.rule ?? null
  );
}

interface NewCorrection {
  projectId: string | null;
  taskId: string | null;
  class: string;
  source: string;
  note: string;
}

/** Inserts a correction (taking the class's rule) and its `correction.added` event. */
function insertCorrection(engine: Engine, fields: NewCorrection, actor: Actor): Correction {
  return engine.store.transaction(() => {
    const row = engine.store.corrections.insert({ ...fields, rule: ruleOf(engine, fields.class) });
    engine.emit({
      projectId: row.projectId,
      taskId: row.taskId,
      type: "correction.added",
      actor,
      data: { correctionId: row.id, class: row.class, source: row.source },
    });
    return row;
  });
}

function isOpen(task: Task): boolean {
  return task.status !== "done" && task.status !== "cancelled";
}

/** The `core/improve` tasks of a class, oldest first. */
function improveTasks(engine: Engine, cls: string): Task[] {
  return engine.store.tasks
    .list({ processId: IMPROVE_PROCESS })
    .filter((task) => task.input?.class === cls)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
}

function distinctTasks(rows: readonly Correction[]): number {
  return new Set(rows.flatMap((row) => (row.taskId === null ? [] : [row.taskId]))).size;
}

/**
 * Proposes a `core/improve` task when `cls` has corrections on two distinct tasks, no rule and
 * no open improve task: in `proposed`, for the project with the most occurrences (the earlier
 * first occurrence wins a tie), titled `Enforce: <class>`.
 */
async function proposeIfDue(engine: Engine, cls: string): Promise<void> {
  if (isReserved(cls)) return;
  const rows = engine.store.corrections
    .list({ class: cls })
    .sort((a, b) => a.date.localeCompare(b.date));
  if (distinctTasks(rows) < 2 || rows.some((row) => row.rule !== null)) return;
  if (improveTasks(engine, cls).some(isOpen)) return;
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.projectId !== null) counts.set(row.projectId, (counts.get(row.projectId) ?? 0) + 1);
  }
  let project: string | null = null;
  for (const [id, count] of counts) {
    if (project === null || count > (counts.get(project) ?? 0)) project = id;
  }
  if (project === null) return;
  const body = [
    `Corrections of class ${cls}:`,
    "",
    ...rows.map((row) => `- ${row.source}: ${row.note}`),
  ].join("\n");
  await engine.invoke(
    "task.create",
    {
      project,
      process: IMPROVE_PROCESS,
      title: `Enforce: ${cls}`,
      ticket: {
        source: IMPROVE_TICKET_SOURCE,
        externalId: cls,
        title: `Enforce: ${cls}`,
        body,
      },
      input: { class: cls },
    },
    "system",
  );
}

/** The automatic `unclassified` corrections of review findings, escalations and resolve notes. */
export function recordAutomatic(event: FactoryEvent, engine: Engine): void {
  const taskId = event.taskId;
  if (taskId === null) return;
  const add = (source: string, note: string) =>
    insertCorrection(
      engine,
      { projectId: event.projectId, taskId, class: UNCLASSIFIED, source, note },
      "system",
    );
  switch (event.type) {
    case "review.submitted": {
      const review = engine.store.reviews.get(event.data.reviewId);
      if (review === null) return;
      engine.store.transaction(() => {
        for (const finding of review.findings) {
          if (!MUST_RESOLVE.includes(finding.severity)) continue;
          add(`task:${taskId}/review:${String(review.round)}/${finding.id}`, finding.summary);
        }
      });
      return;
    }
    case "task.needs_human":
      add(`task:${taskId}/escalation`, event.data.reason);
      return;
    case "task.resolved":
      if (event.data.note !== null && event.data.note.trim() !== "") {
        add(`task:${taskId}/human`, event.data.note);
      }
      return;
    default:
      return;
  }
}

function summaries(engine: Engine, rows: readonly Correction[]): CorrectionClassSummary[] {
  const byClass = new Map<string, Correction[]>();
  for (const row of rows) {
    if (isReserved(row.class)) continue;
    const group = byClass.get(row.class);
    if (group === undefined) byClass.set(row.class, [row]);
    else group.push(row);
  }
  return [...byClass]
    .map(([cls, group]) => {
      // The open improve task of the class, else the latest one.
      const improve = improveTasks(engine, cls);
      return {
        class: cls,
        occurrences: group.length,
        tasks: distinctTasks(group),
        rule: ruleOf(engine, cls),
        improveTaskId: (improve.find(isOpen) ?? improve.at(-1))?.id ?? null,
      };
    })
    .sort(
      (a, b) =>
        Number(a.rule !== null) - Number(b.rule !== null) ||
        b.occurrences - a.occurrences ||
        a.class.localeCompare(b.class),
    );
}

export const correctionHandlers: [string, Handler][] = [
  handle("correction.add", async (input, { engine, actor }) => {
    const task = input.task === undefined ? null : engine.store.tasks.get(input.task);
    if (task === null && input.task !== undefined) {
      throw new FctryError("not_found", `Task ${input.task} not found`);
    }
    if (input.project !== undefined && engine.store.projects.get(input.project) === null) {
      throw new FctryError("not_found", `Project ${input.project} not found`);
    }
    if (task !== null && input.project !== undefined && task.project_id !== input.project) {
      throw new FctryError(
        "invalid_input",
        `project: task ${task.id} belongs to project ${task.project_id}`,
      );
    }
    const row = insertCorrection(
      engine,
      {
        projectId: input.project ?? task?.project_id ?? null,
        taskId: task?.id ?? null,
        class: input.class ?? UNCLASSIFIED,
        source: input.source,
        note: input.note,
      },
      actor,
    );
    await proposeIfDue(engine, row.class);
    return row;
  }),
  handle("correction.list", (input, { engine }) =>
    engine.store.corrections.list({
      ...(input.project === undefined ? {} : { projectId: input.project }),
      ...(input.class === undefined ? {} : { class: input.class }),
    }),
  ),
  handle("correction.classify", async (input, { engine }) => {
    const row = engine.store.corrections.get(input.id);
    if (row === null) throw new FctryError("not_found", `Correction ${input.id} not found`);
    const updated = engine.store.corrections.update(row.id, {
      class: input.class,
      rule: ruleOf(engine, input.class),
    });
    await proposeIfDue(engine, updated.class);
    return updated;
  }),
  handle("correction.report", (input, { engine }): CorrectionReport => {
    const classes = summaries(
      engine,
      engine.store.corrections.list(
        input.project === undefined ? {} : { projectId: input.project },
      ),
    );
    return { due: classes.filter((c) => c.tasks >= 2 && c.rule === null), classes };
  }),
  handle("correction.rule", (input, { engine }) => {
    if (isReserved(input.class)) {
      throw new FctryError("invalid_input", `class: ${input.class} is reserved and takes no rule`);
    }
    const corrections = engine.store.corrections.setRule(input.class, input.rule);
    if (corrections === 0) {
      throw new FctryError("not_found", `No correction has class ${input.class}`);
    }
    return { class: input.class, rule: input.rule, corrections };
  }),
];
