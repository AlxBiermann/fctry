import { FctryError, computeStats } from "@fctry/core";
import type { Stats } from "@fctry/core";
import type { Engine, Handler } from "../../types.ts";
import { handle } from "../tasks/handle.ts";

/** The title of a stage in the effective process of a project that has a task of it. */
function stageTitle(
  engine: Engine,
  projectOf: ReadonlyMap<string, string>,
  process: string,
  stage: string,
): string | undefined {
  const projectId = projectOf.get(process);
  if (projectId === undefined) return undefined;
  try {
    return engine.processes.effective(projectId, process).stages.find((s) => s.id === stage)?.title;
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
  return {
    ...stats,
    stageTime: stats.stageTime.map((row) => {
      const title = stageTitle(engine, projectOf, row.process, row.stage);
      return title === undefined ? row : { ...row, stageTitle: title };
    }),
  };
}

export const statsHandlers: [string, Handler][] = [
  handle("stats.get", ({ project, days }, { engine }) => statsOf(engine, project ?? null, days)),
];
