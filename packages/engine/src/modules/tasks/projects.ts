import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  FctryError,
  OPEN_TASK_STATUSES,
  TASK_STATUSES,
  applyAgentsPatch,
  projectSettingsSchema,
  slugify,
} from "@fctry/core";
import type { Project, ProjectSummary, StatusCounts } from "@fctry/core";
import { getProject } from "../../flow.ts";
import { defaultBranch, topLevel } from "../../git.ts";
import type { Engine, Handler } from "../../types.ts";
import { checkAgentsPatch } from "./agents.ts";
import { readConfig } from "./config.ts";
import { handle } from "./handle.ts";

function summary(engine: Engine, project: Project): ProjectSummary {
  const counts = Object.fromEntries(TASK_STATUSES.map((status) => [status, 0])) as StatusCounts;
  for (const task of engine.store.tasks.list({ projectId: project.id })) counts[task.status] += 1;
  return { ...project, taskCounts: counts };
}

/** Only list the current level. Git validation and registration belong to project.add. */
async function browseFolders(path = homedir(), hidden = false) {
  if (!isAbsolute(path)) throw new FctryError("invalid_input", "Choose an absolute folder path.");
  const folder = resolve(path);
  const entries = await readdir(folder, { withFileTypes: true }).catch((error: unknown) => {
    if (!(error instanceof Error && "code" in error)) throw error;
    switch (error.code) {
      case "EACCES":
      case "EPERM":
        throw new FctryError("invalid_input", "You don’t have permission to read this folder.");
      case "ENOENT":
      case "ENOTDIR":
      case "ELOOP":
      case "ENAMETOOLONG":
        throw new FctryError("invalid_input", "This path does not lead to an available folder.");
      default:
        throw error;
    }
  });
  const folders: string[] = [];
  for (const entry of entries) {
    if (!hidden && entry.name.startsWith(".")) continue;
    if (entry.isSymbolicLink()) {
      // A broken or inaccessible link should not hide its siblings.
      const target = await stat(join(folder, entry.name)).catch(() => null);
      if (!target?.isDirectory()) continue;
    } else if (!entry.isDirectory()) continue;
    folders.push(entry.name);
  }
  folders.sort((a, b) => a.localeCompare(b));
  return { path: folder, folders };
}

async function repositoryRoot(path: string): Promise<string> {
  const absolute = resolve(path);
  const info = await stat(absolute).catch(() => null);
  if (info?.isDirectory() !== true) {
    throw new FctryError("invalid_input", `path: ${absolute} is not a directory`);
  }
  const root = await topLevel(absolute);
  if (root === null) {
    throw new FctryError("invalid_input", `path: ${absolute} is not a git repository`);
  }
  return realpath(root);
}

export const projectHandlers: [string, Handler][] = [
  handle("project.list", (_input, { engine }) =>
    engine.store.projects.list().map((project) => summary(engine, project)),
  ),
  handle("project.browse", ({ path, hidden }) => browseFolders(path, hidden)),
  handle("project.get", ({ id }, { engine }) => summary(engine, getProject(engine, id))),
  handle("project.add", async (input, { engine, actor }) => {
    const repoPath = await repositoryRoot(input.path);
    const id = input.id ?? slugify(basename(repoPath));
    if (id === "") {
      throw new FctryError("invalid_input", "id: the directory name gives no id. Pass an id.");
    }
    const branch = input.defaultBranch ?? (await defaultBranch(repoPath));
    const { harness, ...settings } = (await readConfig(engine.home)).projectDefaults;
    return engine.store.transaction(() => {
      const byPath = engine.store.projects.getByPath(repoPath);
      if (byPath !== null) {
        throw new FctryError("conflict", `Project ${byPath.id} already has ${repoPath}.`);
      }
      if (engine.store.projects.get(id) !== null) {
        throw new FctryError("conflict", `Project ${id} already exists. Pass another id.`);
      }
      const project = engine.store.projects.insert({
        id,
        name: input.name ?? basename(repoPath),
        repoPath,
        defaultBranch: branch,
        harness: input.harness ?? harness,
        settings: { ...settings, agents: {} },
      });
      engine.emit({
        projectId: project.id,
        taskId: null,
        type: "project.added",
        actor,
        data: { name: project.name, repoPath: project.repoPath },
      });
      return project;
    });
  }),
  handle("project.update", ({ id, settings, ...fields }, { engine }) => {
    const project = getProject(engine, id);
    if (settings?.agents !== undefined)
      checkAgentsPatch(engine, id, settings.agents, project.settings.agents);
    const gate = settings?.gate === undefined ? project.settings.gate : settings.gate;
    const reviewRounds =
      settings?.reviewRounds === undefined ? project.settings.reviewRounds : settings.reviewRounds;
    return engine.store.projects.update(id, {
      ...(fields.name === undefined ? {} : { name: fields.name }),
      ...(fields.defaultBranch === undefined ? {} : { defaultBranch: fields.defaultBranch }),
      ...(fields.harness === undefined ? {} : { harness: fields.harness }),
      ...(settings === undefined
        ? {}
        : {
            settings: projectSettingsSchema.parse({
              ...(gate == null ? {} : { gate }),
              ...(reviewRounds == null ? {} : { reviewRounds }),
              worktrees: settings.worktrees ?? project.settings.worktrees,
              autoLaunch: { ...project.settings.autoLaunch, ...settings.autoLaunch },
              agents:
                settings.agents === undefined
                  ? project.settings.agents
                  : applyAgentsPatch(project.settings.agents, settings.agents),
            }),
          }),
    });
  }),
  handle("project.remove", ({ id }, { engine, actor }) =>
    engine.store.transaction(() => {
      const project = getProject(engine, id);
      const open = engine.store.tasks.list({ projectId: id, status: OPEN_TASK_STATUSES }).length;
      if (open > 0) {
        throw new FctryError(
          "conflict",
          `Project has ${String(open)} open tasks. Cancel them first.`,
        );
      }
      if (engine.store.agentRuns.open().some((run) => run.projectId === id)) {
        throw new FctryError("conflict", "Project has live agent runs. Stop them in Agents first.");
      }
      engine.store.projects.delete(id);
      engine.emit({
        projectId: id,
        taskId: null,
        type: "project.removed",
        actor,
        data: { name: project.name },
      });
      return { id, removed: true as const };
    }),
  ),
];
