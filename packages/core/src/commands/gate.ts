import { z } from "zod";
import { projectIdSchema, taskIdSchema } from "../ids.ts";
import { gateConfigViewSchema, gateRunSchema, gateViewSchema } from "../schemas/gate.ts";
import { commandGroup, defineCommand } from "./define.ts";

export const gateCommands = commandGroup(
  defineCommand({
    name: "gate.run",
    description:
      "Run the gate on a task's worktree. While a run is going, returns that run instead of starting another.",
    input: z.strictObject({ id: taskIdSchema }),
    output: gateRunSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "gate.get",
    description:
      "Get a gate run (the latest unless run is given) and the earlier runs. With wait: true, waits for the running run to finish first.",
    input: z.strictObject({
      id: taskIdSchema,
      run: z.string().optional(),
      wait: z.boolean().optional(),
    }),
    output: gateViewSchema,
    text: (view) => {
      if (view.run === null) {
        return "No gate has run. The gate starts when the task moves to Validating.";
      }
      if (view.run.report !== null) return view.run.report;
      const running = view.run.checks.find((check) => check.status === "run");
      return running === undefined ? "Gate running" : `Gate running: ${running.id}`;
    },
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "gate.config",
    description: "Read a project's .fctry/gate.json from its main checkout.",
    input: z.strictObject({ project: projectIdSchema }),
    output: gateConfigViewSchema,
    mcp: false,
    positional: ["project"],
  }),
);
