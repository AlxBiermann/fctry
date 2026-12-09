import { z } from "zod";
import { slugSchema, taskIdSchema } from "../ids.ts";
import { commandGroup, defineCommand } from "./define.ts";

export const herdrCommands = commandGroup(
  defineCommand({
    name: "herdr.status",
    description: "Whether herdr is on PATH and enabled.",
    input: z.strictObject({}),
    output: z.strictObject({
      available: z.boolean(),
      version: z.string().nullable(),
      enabled: z.boolean(),
    }),
    mcp: false,
  }),
  defineCommand({
    name: "herdr.launch",
    description:
      "Launch an agent for a task in a new herdr workspace with a launcher's prompt (default start); a live agent only gets the prompt.",
    input: z.strictObject({ id: taskIdSchema, launcher: slugSchema.optional() }),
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
    description: "Focus the herdr workspace of a task's agent.",
    input: z.strictObject({ id: taskIdSchema }),
    output: z.strictObject({ workspace: z.string() }),
    mcp: false,
    positional: ["id"],
  }),
);
