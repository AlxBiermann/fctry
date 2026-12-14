import { z } from "zod";
import { projectIdSchema, taskIdSchema } from "../ids.ts";
import {
  gateConfigSchema,
  gateConfigViewSchema,
  gateRunSchema,
  gateScopeSchema,
  gateViewSchema,
} from "../schemas/gate.ts";
import { commandGroup, defineCommand } from "./define.ts";

export const gateCommands = commandGroup(
  defineCommand({
    name: "gate.run",
    description:
      "Run the gate on a task's worktree. While a run is going, returns that run instead of starting another.",
    input: z.strictObject({
      id: taskIdSchema.describe("The task id, like B-14"),
    }),
    output: gateRunSchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "gate.get",
    description:
      "Get a gate run (the latest unless run is given) and the earlier runs. With wait: true, waits for the running run to finish first.",
    input: z.strictObject({
      id: taskIdSchema.describe("The task id, like B-14"),
      run: z
        .string()
        .optional()
        .describe(
          "Id of an earlier gate run from runs in a previous answer; the latest without it",
        ),
      wait: z
        .boolean()
        .optional()
        .describe("true waits until the running run finishes before answering"),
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
    description:
      "Read the project's gate from user settings or the main checkout: scope, path, checks and problems.",
    input: z.strictObject({
      project: projectIdSchema.describe(
        "The project id, a kebab-case slug as project list shows it",
      ),
    }),
    output: gateConfigViewSchema,
    mcp: true,
    positional: ["project"],
  }),
  defineCommand({
    name: "gate.init",
    description:
      "Create a gate in the repository or your local project settings without replacing an existing gate.",
    input: z.strictObject({
      project: projectIdSchema.describe("The project id as project list shows it"),
      scope: gateScopeSchema.describe("Where to save the gate: repo or user"),
      config: gateConfigSchema.describe("Gate configuration as JSON or @file"),
    }),
    output: gateConfigViewSchema,
    mcp: false,
    human: true,
    positional: ["project"],
  }),
);
