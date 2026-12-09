import { FctryError } from "@fctry/core";
import type { Handler } from "../../types.ts";
import { handle } from "../tasks/handle.ts";

export const errorHandlers: [string, Handler][] = [
  handle("error.report", ({ task: taskId, message, detail }, { engine, actor }) => {
    const task = taskId === undefined ? null : engine.store.tasks.get(taskId);
    if (task === null && taskId !== undefined) {
      throw new FctryError("not_found", `Task ${taskId} not found`);
    }
    return engine.store.transaction(() => {
      const row = engine.store.errors.insert({
        projectId: task?.project_id ?? null,
        taskId: task?.id ?? null,
        source: actor,
        message,
        detail: detail ?? null,
      });
      engine.emit({
        projectId: row.projectId,
        taskId: row.taskId,
        type: "error.reported",
        actor,
        data: { errorId: row.id, source: row.source, message: row.message },
      });
      return row;
    });
  }),
  handle("error.list", ({ project, resolved }, { engine }) =>
    engine.store.errors.list({
      ...(project === undefined ? {} : { projectId: project }),
      resolved: resolved ?? false,
    }),
  ),
  handle("error.resolve", ({ id }, { engine }) => {
    const row = engine.store.errors.get(id);
    if (row === null) throw new FctryError("not_found", `Error ${id} not found`);
    return row.resolvedAt === null ? engine.store.errors.resolve(id) : row;
  }),
];
