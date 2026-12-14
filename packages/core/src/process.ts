import type { TaskStatus } from "./enums.ts";
import { FctryError } from "./errors.ts";
import type { Process, ProcessPatch, Stage, Transition } from "./schemas/process.ts";
import { BUILTIN_GUARDS } from "./schemas/process.ts";

/** The stage `id` of `process`; null when it has none. */
export function stageOf(process: Process, id: string): Stage | null {
  return process.stages.find((stage) => stage.id === id) ?? null;
}

/** Index of stage `id` in the stage order; -1 when unknown. */
function stageIndex(process: Process, id: string): number {
  return process.stages.findIndex((stage) => stage.id === id);
}

/** Every transition leaving `stageId`, in file order. */
export function transitionsFrom(process: Process, stageId: string): Transition[] {
  return process.transitions.filter((transition) => transition.from === stageId);
}

/** The first transition from `stageId` to a later stage; null when there is none. */
export function forwardTransition(process: Process, stageId: string): Transition | null {
  const from = stageIndex(process, stageId);
  return (
    transitionsFrom(process, stageId).find(
      (transition) => stageIndex(process, transition.to) > from,
    ) ?? null
  );
}

/** An initial human stage hands off via its first forward transition, not the next row. */
export function agentStage(process: Process, task: { stage: string }): Stage | null {
  const stage = stageOf(process, task.stage);
  if (stage?.driver === "agent") return stage;
  if (stage?.driver !== "human" || process.stages[0]?.id !== task.stage) return null;
  const next = forwardTransition(process, task.stage);
  const target = next === null ? null : stageOf(process, next.to);
  return target?.driver === "agent" ? target : null;
}

/** The first transition from `stageId` to an earlier stage; null when there is none. */
export function backTransition(process: Process, stageId: string): Transition | null {
  const from = stageIndex(process, stageId);
  return (
    transitionsFrom(process, stageId).find(
      (transition) => stageIndex(process, transition.to) < from,
    ) ?? null
  );
}

/** The earliest agent-driven stage at or before `stageId` (`task.resolve retry`); null for none. */
export function firstAgentStageAtOrBefore(process: Process, stageId: string): Stage | null {
  const at = stageIndex(process, stageId);
  if (at === -1) return null;
  return process.stages.slice(0, at + 1).find((stage) => stage.driver === "agent") ?? null;
}

/** The first terminal stage; null when the process has none. */
export function terminalStage(process: Process): Stage | null {
  return process.stages.find((stage) => stage.terminal === true) ?? null;
}

/** Resolve a human's selection the same way in the dialog and the command. */
export function overrideTarget(
  process: Process,
  currentStage: string,
  input: { stage?: string | undefined; status?: TaskStatus | undefined },
): { stage: string; status: TaskStatus } {
  let target = stageOf(process, input.stage ?? currentStage);
  if (input.stage !== undefined && target === null) {
    throw new FctryError("invalid_input", `${process.title} has no stage ${input.stage}.`);
  }
  const status = input.status ?? (target?.terminal === true ? "done" : "active");
  const terminal = terminalStage(process);
  if (input.stage === undefined) {
    if (status === "done" && target?.terminal !== true) target = terminal ?? target;
    if (status !== "done" && target?.terminal === true) {
      target = process.stages.find((stage) => !stage.terminal) ?? null;
    }
  }
  if (target === null || (terminal !== null && !!target.terminal !== (status === "done"))) {
    throw new FctryError(
      "invalid_input",
      "Choose a terminal stage for done and a non-terminal stage for any other status.",
    );
  }
  return { stage: target.id, status };
}

/** Whether a task in `stage` counts as in flight: an agent or the system moves it on. */
export function isInFlightStage(stage: Stage): boolean {
  return stage.driver === "agent" || stage.driver === "system";
}

/** Whether `id` is a guard of the built-in set. */
export function isBuiltinGuard(id: string): boolean {
  return (BUILTIN_GUARDS as readonly string[]).includes(id);
}

/** A patch of one plugin, in the order plugins were enabled. */
export interface PluginPatch {
  pluginId: string;
  patch: ProcessPatch;
}

export type PatchResult = { ok: true; process: Process } | { ok: false; problems: string[] };

/**
 * Applies one patch to `process` (addressed as `ref`): each inserted stage, then stage skills and
 * limits. An inserted stage splits the forward transition leaving `after`: `after` to the new
 * stage keeps the original guards, the new stage to the original target gets the patch's
 * `guards`. A patch naming another process, an unknown stage, or an unknown guard is refused.
 */
export function applyPatch(
  ref: string,
  process: Process,
  patch: ProcessPatch,
  isKnownGuard: (id: string) => boolean,
): PatchResult {
  if (patch.process !== ref) {
    return { ok: false, problems: [`Patch names process ${patch.process}, not ${ref}`] };
  }
  const problems: string[] = [];
  let stages = process.stages.map((stage) => ({ ...stage }));
  let transitions = process.transitions.map((transition) => ({
    ...transition,
    guards: [...transition.guards],
  }));
  for (const insert of patch.insertStages ?? []) {
    const current = { ...process, stages, transitions };
    const after = stageIndex(current, insert.after);
    if (after === -1) {
      problems.push(`Process ${ref} has no stage ${insert.after}`);
      continue;
    }
    if (stageIndex(current, insert.stage.id) !== -1) {
      problems.push(`Process ${ref} already has a stage ${insert.stage.id}`);
      continue;
    }
    const unknown = insert.guards.filter((guard) => !isKnownGuard(guard));
    if (unknown.length > 0) {
      problems.push(...unknown.map((guard) => `Unknown guard ${guard}`));
      continue;
    }
    const split = forwardTransition(current, insert.after);
    if (split === null) {
      problems.push(`Stage ${insert.after} of process ${ref} has no forward transition to split`);
      continue;
    }
    stages = [...stages.slice(0, after + 1), { ...insert.stage }, ...stages.slice(after + 1)];
    transitions = transitions.flatMap((transition) =>
      transition === split
        ? [
            { from: split.from, to: insert.stage.id, guards: split.guards },
            { from: insert.stage.id, to: split.to, guards: [...insert.guards] },
          ]
        : [transition],
    );
  }
  for (const [stageId, skill] of Object.entries(patch.stageSkills ?? {})) {
    const stage = stages.find((candidate) => candidate.id === stageId);
    if (stage === undefined) problems.push(`Process ${ref} has no stage ${stageId}`);
    else stage.skill = skill;
  }
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    process: {
      ...process,
      limits: {
        maxFixRounds: patch.limits?.maxFixRounds ?? process.limits.maxFixRounds,
        maxRedRounds: patch.limits?.maxRedRounds ?? process.limits.maxRedRounds,
      },
      stages,
      transitions,
    },
  };
}

/** The effective process and, per plugin whose patch was refused, its problems. */
export interface ResolvedProcess {
  process: Process;
  errors: { pluginId: string; problems: string[] }[];
}

/**
 * The effective process of `base` (addressed as `ref`): the patches that target `ref` applied in
 * the given order (the order plugins were enabled). A refused patch changes nothing and is listed
 * under `errors`, so its plugin can be put in state `error`. A guard is known when it is built in
 * or `isKnownGuard` says so.
 */
export function resolveProcess(
  ref: string,
  base: Process,
  patches: readonly PluginPatch[],
  isKnownGuard: (id: string) => boolean = () => false,
): ResolvedProcess {
  const known = (id: string) => isBuiltinGuard(id) || isKnownGuard(id);
  let process = base;
  const errors: ResolvedProcess["errors"] = [];
  for (const { pluginId, patch } of patches) {
    if (patch.process !== ref) continue;
    const result = applyPatch(ref, process, patch, known);
    if (result.ok) process = result.process;
    else errors.push({ pluginId, problems: result.problems });
  }
  return { process, errors };
}

/** The problem of a patch whose process is none of `knownRefs`; null when it names a known one. */
export function unknownProcessProblem(
  patch: ProcessPatch,
  knownRefs: readonly string[],
): string | null {
  return knownRefs.includes(patch.process) ? null : `Unknown process ${patch.process}`;
}
