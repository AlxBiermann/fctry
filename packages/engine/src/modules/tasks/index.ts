import { isEventType } from "@fctry/core";
import { afterGate } from "../../flow.ts";
import type { EngineModule } from "../../types.ts";
import { diffHandlers } from "./diff.ts";
import { handle } from "./handle.ts";
import { projectHandlers } from "./projects.ts";
import { reviewHandlers } from "./review.ts";
import { sessionHandlers } from "./sessions.ts";
import { skillHandlers } from "./skills.ts";
import { specHandlers } from "./spec.ts";
import { taskHandlers } from "./tasks.ts";
import { boardOf, dashboardOf } from "./views.ts";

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
    ...viewHandlers,
  ]),
  async onEvent(event, engine) {
    if (isEventType(event, "gate.finished")) await afterGate(engine, event);
  },
};
