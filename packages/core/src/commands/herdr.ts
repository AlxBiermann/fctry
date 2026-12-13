import { z } from "zod";
import { herdrClientSchema } from "../enums.ts";
import { slugSchema, taskIdSchema } from "../ids.ts";
import { commandGroup, defineCommand } from "./define.ts";

export const herdrCommands = commandGroup(
  defineCommand({
    name: "herdr.status",
    description: "Whether the configured herdr client is on PATH and enabled.",
    input: z.strictObject({}),
    output: z.strictObject({
      available: z.boolean(),
      version: z.string().nullable(),
      enabled: z.boolean(),
      client: herdrClientSchema,
    }),
    mcp: false,
  }),
  defineCommand({
    name: "herdr.launch",
    human: true,
    description:
      "Launch an agent for a task in a new herdr workspace (a herdr-app space) with a launcher's prompt (default start); a live agent only gets the prompt.",
    input: z.strictObject({
      id: taskIdSchema.describe("The task id, like B-14"),
      launcher: slugSchema
        .optional()
        .describe("Id of a launcher in config.json, like start or review; default start"),
    }),
    output: z.strictObject({
      name: z.string(),
      workspace: z.string(),
      pane: z.string(),
      prompt: z.string(),
      /** true when the agent was already live and only the prompt was sent. */
      reused: z.boolean(),
    }),
    mcp: false,
    positional: ["id"],
  }),
  defineCommand({
    name: "herdr.focus",
    description: "Focus the herdr workspace (in herdr-app the terminal) of a task's agent.",
    input: z.strictObject({
      id: taskIdSchema.describe("The task id, like B-14"),
      runId: z.string().min(1).optional().describe("Show the terminal of this specific live run"),
    }),
    output: z.strictObject({ workspace: z.string() }),
    mcp: false,
    positional: ["id"],
  }),
);
