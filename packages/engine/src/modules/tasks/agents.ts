import { isDeepStrictEqual } from "node:util";
import { FctryError, SESSION_ROLES, stageOf } from "@fctry/core";
import type { Agents, AgentsPatch, AgentsView, Process } from "@fctry/core";
import { getProject } from "../../flow.ts";
import type { Engine, Handler } from "../../types.ts";
import { pluginOptions } from "../agents/providers.ts";
import { hostOf } from "../plugins/index.ts";
import { readConfig } from "./config.ts";
import { handle } from "./handle.ts";

/** The process `ref` as `projectId` sees it (`""`: the processes of every project). */
function processFor(engine: Engine, projectId: string, ref: string): Process {
  try {
    return engine.processes.effective(projectId, ref);
  } catch (error) {
    if (error instanceof FctryError && error.code === "not_found") {
      throw new FctryError("invalid_input", `agents: ${ref} is not a process here`);
    }
    throw error;
  }
}

/** Refuses an entry for an unknown process or a model hint for a stage no agent works. */
export function checkAgentsPatch(
  engine: Engine,
  projectId: string,
  patch: AgentsPatch,
  previous: Agents,
): void {
  for (const [ref, entry] of Object.entries(patch)) {
    if (entry === null) continue;
    const process = processFor(engine, projectId, ref);
    for (const role of SESSION_ROLES) {
      const choice = entry.runtime?.[role];
      // Editing the other role or guidance must not erase a temporarily unavailable assignment.
      if (
        choice?.kind.startsWith("plugin/") &&
        !isDeepStrictEqual(choice, previous[ref]?.runtime?.[role])
      )
        pluginOptions(engine, projectId, choice);
    }
    for (const stage of Object.keys(entry.stages ?? {})) {
      if (stageOf(process, stage)?.driver !== "agent") {
        throw new FctryError(
          "invalid_input",
          `agents.${ref}.stages: ${stage} is not an agent stage of ${ref}`,
        );
      }
    }
  }
}

async function agentsView(engine: Engine, projectId: string | undefined): Promise<AgentsView> {
  const config = await readConfig(engine.home);
  const project = projectId === undefined ? null : getProject(engine, projectId);
  const processes = engine.processes.list(project?.id).map((info) => {
    const process = engine.processes.effective(project?.id ?? "", info.ref);
    return {
      ref: info.ref,
      title: process.title,
      kind: process.kind,
      stages: process.stages.map((stage) => ({
        id: stage.id,
        title: stage.title,
        driver: stage.driver ?? null,
        role: stage.driver === "agent" ? (stage.role ?? "worker") : null,
        skill: stage.skill,
      })),
    };
  });
  return {
    runtimes: await hostOf(engine).agentCatalog(projectId ?? ""),
    project:
      project === null ? null : { id: project.id, name: project.name, harness: project.harness },
    processes,
    defaults: config.agents,
    overrides: project?.settings.agents ?? null,
  };
}

export const agentHandlers: [string, Handler][] = [
  handle("settings.agents", ({ project }, { engine }) => agentsView(engine, project)),
];
