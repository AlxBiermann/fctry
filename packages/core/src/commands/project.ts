import { z } from "zod";
import { projectIdSchema } from "../ids.ts";
import { commandTextSchema, harnessSchema, nonBlankSchema } from "../schemas/common.ts";
import {
  projectSchema,
  projectSettingsPatchSchema,
  projectSummarySchema,
} from "../schemas/project.ts";
import { commandGroup, defineCommand } from "./define.ts";

const byId = z.strictObject({
  id: projectIdSchema.describe("The project id, a kebab-case slug as project_list shows it"),
});

export const projectCommands = commandGroup(
  defineCommand({
    name: "project.list",
    description: "List the projects with their task counts.",
    input: z.strictObject({}),
    output: z.array(projectSummarySchema),
    mcp: true,
  }),
  defineCommand({
    name: "project.browse",
    description: "List the immediate subfolders of a local folder without adding a project.",
    input: z.strictObject({
      path: commandTextSchema.optional().describe("Folder to open; defaults to your home folder"),
      hidden: z.boolean().optional().describe("Include folders whose names start with a dot"),
    }),
    output: z.strictObject({ path: z.string(), folders: z.array(z.string()) }),
    positional: ["path"],
    mcp: false,
    human: true,
  }),
  defineCommand({
    name: "project.add",
    description:
      "Add a git repository as a project. The id defaults to the directory name as a slug, the default branch to the repository's.",
    input: z.strictObject({
      path: nonBlankSchema.describe("Path of the git repository on this machine"),
      id: projectIdSchema
        .optional()
        .describe("The project id, a kebab-case slug; defaults to the directory name"),
      name: nonBlankSchema.optional().describe("Display name; defaults to the id"),
      defaultBranch: nonBlankSchema
        .optional()
        .describe("Branch that pull requests target; defaults to the repository's"),
      harness: harnessSchema
        .optional()
        .describe("Agent harness that works the project's tasks, like claude or codex"),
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
      id: projectIdSchema.describe("The project id, a kebab-case slug as project list shows it"),
      name: nonBlankSchema.optional().describe("New display name"),
      defaultBranch: nonBlankSchema.optional().describe("New branch that pull requests target"),
      harness: harnessSchema.optional().describe("New agent harness, like claude or codex"),
      settings: projectSettingsPatchSchema
        .optional()
        .describe(
          "Project settings as JSON (worktrees, autoLaunch, agents, reviewRounds, gate). Set reviewRounds to null to use the global limit or gate to null to use the repository again.",
        ),
    }),
    output: projectSchema,
    mcp: false,
    human: true,
    positional: ["id"],
  }),
  defineCommand({
    name: "project.remove",
    description:
      "Remove a project and its tasks from fctry. Refused while it has active, paused or escalated tasks. The repository is never touched.",
    input: byId,
    output: z.strictObject({ id: z.string(), removed: z.literal(true) }),
    mcp: false,
    human: true,
    positional: ["id"],
  }),
);
