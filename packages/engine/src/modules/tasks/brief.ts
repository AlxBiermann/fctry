import {
  PLUGIN_BRIEF_NOTE_TIMEOUT_MS,
  backTransition,
  failedCheckIds,
  nextSentence,
  parseRef,
  pluginActor,
  resolveAgents,
  skillUri,
  stageOf,
} from "@fctry/core";
import type {
  Brief,
  BriefFeedback,
  GateRun,
  Handover,
  Process,
  Review,
  SessionRole,
} from "@fctry/core";
import { recordError } from "../../engine.ts";
import { parsedSpec } from "../../flow.ts";
import type { Loaded } from "../../flow.ts";
import type { Engine } from "../../types.ts";
import { loadGateConfig } from "../gate/config.ts";
import { readConfig } from "./config.ts";

/** The project's checks; empty when the gate is missing, unreadable or invalid. */
async function gateChecks(project: Loaded["project"]): Promise<Brief["checks"]> {
  const loaded = await loadGateConfig(project).catch(() => null);
  return (loaded?.config?.checks ?? []).map((check) => ({
    id: check.id,
    run: check.run,
    files: check.files ?? null,
  }));
}

/**
 * The effective working preferences and model hints. If the workspace config is unreadable,
 * the project's own settings still apply.
 */
async function processAgents(engine: Engine, loaded: Loaded) {
  const { task, project } = loaded;
  const defaults = (await readConfig(engine.home).catch(() => null))?.agents ?? {};
  return resolveAgents(defaults, project.settings.agents, task.process_id);
}

/** Whether findings of this process are fixed by the worker: a review stage that can send back. */
function findingsAreFixed(process: Process): boolean {
  return process.stages.some(
    (stage) => stage.role === "reviewer" && backTransition(process, stage.id) !== null,
  );
}

/** Open feedback, then the unresolved findings of every round the worker must answer. */
export function briefFeedback(
  engine: Engine,
  loaded: Loaded,
  reviews: readonly Review[] = engine.store.reviews.listByTask(loaded.task.id),
): BriefFeedback[] {
  const feedback: BriefFeedback[] = engine.store.feedback
    .listByTask(loaded.task.id, { open: true })
    .map((item) => ({
      type: "feedback",
      id: item.id,
      source: item.source,
      body: item.body,
      file: item.file,
      line: item.line,
    }));
  if (!findingsAreFixed(loaded.process)) return feedback;
  const findings: BriefFeedback[] = reviews.flatMap((review) =>
    review.findings
      .filter((finding) => finding.resolution === null)
      .map((finding) => ({
        type: "finding" as const,
        id: finding.id,
        round: review.round,
        severity: finding.severity,
        file: finding.file,
        line: finding.line,
        summary: finding.summary,
      })),
  );
  return [...feedback, ...findings];
}

/** The latest finished gate run's failed check ids; empty when it is green or none finished. */
function redChecks(gate: GateRun | null): string[] {
  if (gate?.green !== false) return [];
  return failedCheckIds(
    gate.checks.flatMap((check) =>
      check.status === "pass" || check.status === "fail" || check.status === "skip"
        ? [{ id: check.id, status: check.status, lines: check.lines, fix: check.fix }]
        : [],
    ),
  );
}

/** `brief.next` and `task.get`'s `next`. */
export function nextFor(
  engine: Engine,
  loaded: Loaded,
  role: SessionRole,
  noHandover: boolean,
  feedback: readonly BriefFeedback[] = briefFeedback(engine, loaded),
): string {
  const { task, process } = loaded;
  const findings = feedback.flatMap((item) => (item.type === "finding" ? [item] : []));
  // Name the round whose findings are open (after a retry `fix_rounds` no longer matches it).
  const openRound = findings.reduce((round, item) => Math.max(round, item.round), 0);
  return nextSentence({
    process,
    stage: task.stage,
    status: task.status,
    role,
    fixRound: openRound > 0 ? openRound : task.fix_rounds,
    needsHumanReason: task.needs_human_reason,
    failedChecks: redChecks(engine.store.gateRuns.latest(task.id)),
    openFindings: findings.length,
    openFeedback: feedback.length - findings.length,
    noHandover,
  });
}

/**
 * The notes of the enabled plugins. A note function that throws or gives no answer in time is
 * recorded as an error of its plugin and its note is left out.
 */
async function briefNotes(
  engine: Engine,
  loaded: Loaded,
  role: SessionRole,
): Promise<Brief["notes"]> {
  const { task, project } = loaded;
  const notes: Brief["notes"] = [];
  for (const { pluginId, fn } of engine.briefNotes.list(project.id)) {
    const { promise: timeout, reject } = Promise.withResolvers<never>();
    const timer = setTimeout(() => {
      reject(
        new Error(
          `Brief note of ${pluginId} gave no answer within ${String(PLUGIN_BRIEF_NOTE_TIMEOUT_MS / 1000)} s`,
        ),
      );
    }, PLUGIN_BRIEF_NOTE_TIMEOUT_MS);
    try {
      const text: unknown = await Promise.race([
        Promise.resolve().then(() => fn({ task, project, role })),
        timeout,
      ]);
      if (typeof text === "string" && text.trim() !== "") {
        notes.push({ plugin: pluginId, text: text.trim() });
      }
    } catch (error) {
      recordError(engine, pluginActor(pluginId), error, { projectId: project.id, taskId: task.id });
    } finally {
      clearTimeout(timer);
    }
  }
  return notes;
}

/** What `task.start` and `task.continue` return. */
export async function buildBrief(
  engine: Engine,
  loaded: Loaded,
  role: SessionRole,
  sessionId: string,
  handover: Handover | null,
  noHandover: boolean,
): Promise<Brief> {
  const { task, project, process } = loaded;
  const spec = parsedSpec(task);
  const skillRef = stageOf(process, task.stage)?.skill ?? null;
  const skill = skillRef === null ? null : parseRef(skillRef);
  const gate = engine.store.gateRuns.latest(task.id);
  const feedback = briefFeedback(engine, loaded);
  const notes = await briefNotes(engine, loaded, role);
  const { guidance, stages } = await processAgents(engine, loaded);
  const hints = skill === null ? undefined : stages[task.stage];
  const { limits } = process;
  return {
    task: {
      id: task.id,
      kind: task.kind,
      process: task.process_id,
      stage: task.stage,
      status: task.status,
      title: task.title,
      fixRound: task.fix_rounds,
      redRound: task.red_rounds,
      project: { id: project.id, repoPath: project.repoPath, defaultBranch: project.defaultBranch },
      worktree:
        task.worktree_path === null
          ? null
          : { path: task.worktree_path, branch: task.branch, baseRef: task.base_ref },
      ticket: task.ticket,
      spec: task.spec_md,
      criteria: spec?.ok === true ? spec.spec.criteria : [],
      pr: task.pr,
      input: task.input,
    },
    role,
    sessionId,
    skill: skill === null ? null : { uri: skillUri(skill.pluginId, skill.id), name: skill.id },
    run: hints === undefined || Object.keys(hints).length === 0 ? null : hints,
    ...(guidance === undefined ? {} : { guidance }),
    handover,
    feedback,
    notes,
    gate:
      gate?.report == null || gate.green === null
        ? null
        : { green: gate.green, failed: redChecks(gate), report: gate.report },
    checks: await gateChecks(project),
    limits: {
      maxRedRounds: limits.maxRedRounds,
      maxFixRounds: limits.maxFixRounds,
      redRoundsLeft: Math.max(0, limits.maxRedRounds - task.red_rounds),
      fixRoundsLeft: Math.max(0, limits.maxFixRounds - task.fix_rounds),
    },
    next: nextFor(engine, loaded, role, noHandover, feedback),
  };
}
