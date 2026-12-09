import { z } from "zod";
import { areaSchema } from "../enums.ts";
import { pluginRefSchema, projectIdSchema } from "../ids.ts";
import { boardSchema, dashboardSchema, statsSchema } from "../schemas/views.ts";
import { commandGroup, defineCommand } from "./define.ts";

export const viewCommands = commandGroup(
  defineCommand({
    name: "dashboard.get",
    description:
      "Home: what needs the human, tasks in flight per project and area, the last 7 days.",
    input: z.strictObject({ project: projectIdSchema.optional() }),
    output: dashboardSchema,
    mcp: false,
  }),
  defineCommand({
    name: "board.get",
    description: "One area's board: the columns of the selected process with their cards.",
    input: z.strictObject({
      area: areaSchema,
      project: projectIdSchema.optional(),
      process: pluginRefSchema.optional(),
    }),
    output: boardSchema,
    mcp: false,
    positional: ["area"],
  }),
  defineCommand({
    name: "stats.get",
    description:
      "Flow statistics over the last days (default 30): throughput, lead time, stage time, review, escalation, gate and proof rates.",
    input: z.strictObject({
      project: projectIdSchema.optional(),
      days: z.int().positive().default(30),
    }),
    output: statsSchema,
    mcp: true,
  }),
);
