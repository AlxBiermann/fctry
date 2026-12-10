import { z } from "zod";
import { projectIdSchema } from "../ids.ts";
import { harnessSchema, nonBlankSchema } from "../schemas/common.ts";
import {
  projectSchema,
  projectSettingsPatchSchema,
  projectSummarySchema,
} from "../schemas/project.ts";
import { commandGroup, defineCommand } from "./define.ts";

const byId = z.strictObject({ id: projectIdSchema });

export const projectCommands = commandGroup(
  defineCommand({
    name: "project.list",
    description: "List the projects with their task counts.",
    input: z.strictObject({}),
    output: z.array(projectSummarySchema),
    mcp: true,
  }),
  defineCommand({
    name: "project.add",
    description:
      "Add a git repository as a project. The id defaults to the directory name as a slug, the default branch to the repository's.",
    input: z.strictObject({
      path: nonBlankSchema,
      id: projectIdSchema.optional(),
      name: nonBlankSchema.optional(),
      defaultBranch: nonBlankSchema.optional(),
      harness: harnessSchema.optional(),
    }),
    output: projectSchema,
    text: (project) => project.id,
    mcp: true,
    positional: ["path"],
  }),
  defineCommand({
    name: "project.get",
    description: "Get one project.",
    input: byId,
    output: projectSummarySchema,
    mcp: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "project.update",
    description: "Change a project's name, default branch, harness or settings.",
    input: z.strictObject({
      id: projectIdSchema,
      name: nonBlankSchema.optional(),
      defaultBranch: nonBlankSchema.optional(),
      harness: harnessSchema.optional(),
      settings: projectSettingsPatchSchema.optional(),
    }),
    output: projectSchema,
    mcp: false,
    positional: ["id"],
  }),
  defineCommand({
    name: "project.remove",
    description:
      "Remove a project and its tasks from fctry. Refused while it has active, paused or escalated tasks. The repository is never touched.",
    input: byId,
    output: z.strictObject({ id: z.string(), removed: z.literal(true) }),
    mcp: true,
    positional: ["id"],
  }),
);
