import { FctryError, computeStats } from "@fctry/core";
import type { Process, Stats } from "@fctry/core";
import type { Engine, Handler } from "../../types.ts";
import { handle } from "../tasks/handle.ts";

/** The effective process of a project that has a task of it; undefined when its plugin is gone. */
function effectiveProcess(
  engine: Engine,
  projectOf: ReadonlyMap<string, string>,
  process: string,
): Process | undefined {
  const projectId = projectOf.get(process);
  if (projectId === undefined) return undefined;
  try {
    return engine.processes.effective(projectId, process);
  } catch (error) {
    // A process whose plugin was removed has no titles any more.
    if (error instanceof FctryError && error.code === "not_found") return undefined;
    throw error;
  }
}

function statsOf(engine: Engine, projectId: string | null, days: number): Stats {
  const { store } = engine;
  if (projectId !== null && store.projects.get(projectId) === null) {
    throw new FctryError("not_found", `Project ${projectId} not found`);
  }
  const scope = projectId === null ? {} : { projectId };
  const tasks = store.tasks.list(scope);
  const stats = computeStats({
    projectId,
    days,
    now: new Date().toISOString(),
    tasks,
    events: store.events.list(scope),
    gateRuns: store.gateRuns.list(scope),
    reviews: tasks.flatMap((task) => store.reviews.listByTask(task.id)),
    proofs: tasks.flatMap((task) => store.proofs.listByTask(task.id)),
  });
  const projectOf = new Map(tasks.map((task) => [task.process_id, task.project_id]));
  const processes = new Map(
    [...projectOf.keys()].map((ref) => [ref, effectiveProcess(engine, projectOf, ref)]),
  );
  return {
    ...stats,
    leadTime: stats.leadTime.map((row) => {
      const process = processes.get(row.process);
      return process === undefined ? row : { ...row, processTitle: process.title };
    }),
    stageTime: stats.stageTime.map((row) => {
      const process = processes.get(row.process);
      if (process === undefined) return row;
      const stageTitle = process.stages.find((stage) => stage.id === row.stage)?.title;
      return {
        ...row,
        processTitle: process.title,
        ...(stageTitle === undefined ? {} : { stageTitle }),
      };
    }),
  };
}

export const statsHandlers: [string, Handler][] = [
  handle("stats.get", ({ project, days }, { engine }) => statsOf(engine, project ?? null, days)),
];
