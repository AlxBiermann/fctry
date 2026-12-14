import { isEventType } from "@fctry/core";
import { afterGate } from "../../flow.ts";
import type { EngineModule } from "../../types.ts";
import { agentHandlers } from "./agents.ts";
import { readConfig } from "./config.ts";
import { diffHandlers } from "./diff.ts";
import { handle } from "./handle.ts";
import { projectHandlers } from "./projects.ts";
import { reviewHandlers } from "./review.ts";
import { sessionHandlers } from "./sessions.ts";
import { skillHandlers } from "./skills.ts";
import { specHandlers } from "./spec.ts";
import { taskHandlers } from "./tasks.ts";
import { boardOf, dashboardOf, warmDiffStats } from "./views.ts";

const viewHandlers = [
  handle("dashboard.get", ({ project }, { engine }) => dashboardOf(engine, project)),
  handle("board.get", (input, { engine }) => boardOf(engine, input)),
];

/**
 * Projects, tasks, sessions, specs, reviews, feedback, pull requests, diffs, skills, settings and
 * the board and dashboard read models; applies a finished gate to a task in a `system` stage.
 */
export const tasksModule: EngineModule = {
  name: "tasks",
  handlers: Object.fromEntries([
    ...projectHandlers,
    ...taskHandlers,
    ...sessionHandlers,
    ...specHandlers,
    ...reviewHandlers,
    ...diffHandlers,
    ...skillHandlers,
    ...agentHandlers,
    ...viewHandlers,
  ]),
  async start(engine) {
    engine.processes.defaultReviewRounds = (await readConfig(engine.home)).reviewRounds;
    // Count the worktree diffs of working cards in the background, one at a time, so the first
    // board after a start does not wait for git.
    const ids = engine.store.tasks
      .list({ status: ["active", "paused", "needs_human"] })
      .map((task) => task.id);
    // Warming is an optimisation: a failure (the engine closed meanwhile) only costs a cold board.
    void (async () => {
      for (const id of ids) await warmDiffStats(engine, id);
    })().catch(() => undefined);
  },
  async onEvent(event, engine) {
    // Warm on entering a working stage or changing its worktree, not on notes and other activity.
    if (
      event.taskId !== null &&
      (event.type === "task.stage_changed" ||
        event.type === "task.started" ||
        (event.type === "task.updated" && event.data.worktree.length > 0))
    ) {
      void warmDiffStats(engine, event.taskId).catch(() => undefined);
    }
    if (isEventType(event, "gate.finished")) await afterGate(engine, event);
  },
};
