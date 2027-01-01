import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  AREAS,
  FctryError,
  TASK_GET_EVENTS,
  agentStage,
  isInFlightStage,
  maintainInputSchema,
  passingProof,
  percentile,
  ratio,
  resolveAgents,
  reviewInputSchema,
  runtimeFor,
  stageOf,
} from "@fctry/core";
import type {
  AgentRun,
  Area,
  AttentionRow,
  AvailableAction,
  Board,
  Card,
  Config,
  Dashboard,
  Decision,
  DetailTab,
  GateRun,
  GateSummary,
  LampState,
  Process,
  Project,
  Stage,
  Task,
  TaskAttention,
  TaskDetail,
} from "@fctry/core";
import { baseRefOf, currentChangeKey, load, parsedSpec, reviewCycle } from "../../flow.ts";
import type { Loaded } from "../../flow.ts";
import type { Engine, TaskEventFacts } from "../../types.ts";
import { availableActions, boardActions, enabledManifests } from "./actions.ts";
import type { LoadedManifest } from "./actions.ts";
import { nextFor } from "./brief.ts";
import { herdrFor } from "../herdr/provider.ts";
import { hostOf } from "../plugins/index.ts";
import { readConfig } from "./config.ts";
import { diffCounts } from "./diff.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** An agent stage without an event for this long and without a live run is stale. */
const STALE_MS = 30 * 60_000;
/** Home's `Last 7 days` and the board summary's `merged in 7 days`. */
const RECENT_DAYS = 7;

export function areaOf(kind: string): Area | null {
  return (AREAS as readonly string[]).includes(kind) ? (kind as Area) : null;
}

/**
 * An agent works the agent stage `stage`. A stopped run does not close a task session, but no
 * longer counts as attached.
 */
function agentAttached(engine: Engine, task: Task, stage: Stage | null): boolean {
  return (
    stage?.driver === "agent" &&
    (task.agent?.runId !== undefined ||
      task.agent?.herdrName !== undefined ||
      engine.store.sessions
        .listOpen(task.id, stage.role ?? "worker")
        .some((session) => !engine.store.agentRuns.endedSession(session.id)))
  );
}

function reviewRound(engine: Engine, task: Task, process: Process): number {
  const { changes, submitted, awaiting: entered } = reviewCycle(engine, task);
  const awaiting = stageOf(process, task.stage)?.role === "reviewer" && entered;
  const round = awaiting || submitted === 0 ? 1 + changes : submitted;
  return Math.min(process.limits.maxFixRounds + 1, round);
}

/** Diff counts of a worktree per task, reused while nothing that could change them moved. */
const diffCache = new Map<string, { key: string; at: number; value: Promise<Card["diff"]> }>();
/** Unstaged edits change no git file; counts older than this must be refreshed before use. */
const DIFF_CACHE_MS = 10_000;

/** The worktree's git directory: `.git` itself, or the `gitdir:` a linked worktree's `.git` names. */
async function gitDirOf(worktree: string): Promise<string> {
  const dotGit = join(worktree, ".git");
  if ((await stat(dotGit)).isDirectory()) return dotGit;
  const pointer = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, "utf8"))?.[1]?.trim();
  if (pointer === undefined) throw new Error(`${dotGit} names no gitdir`);
  return resolve(worktree, pointer);
}

/** What changes with a commit, a checkout or staging: the index and the HEAD reflog. */
async function diffKey(worktree: string): Promise<string> {
  const gitDir = await gitDirOf(worktree);
  const stamp = async (file: string) => {
    const info = await stat(join(gitDir, file)).catch(() => null);
    return info === null ? "" : `${String(info.mtimeMs)}:${String(info.ino)}:${String(info.size)}`;
  };
  return `${await stamp("index")}:${await stamp(join("logs", "HEAD"))}`;
}

/** Warmups and board reads share a count only for the same worktree, base and git state. */
async function diffStats(task: Task, project: Project): Promise<Card["diff"]> {
  const worktree = task.worktree_path;
  if (worktree === null) return null;
  const baseRef = baseRefOf(task, project);
  const state = await diffKey(worktree).catch(() => null);
  if (state === null) return null;
  const key = `${worktree}\0${baseRef}\0${state}`;
  const hit = diffCache.get(task.id);
  if (hit?.key === key && Date.now() - hit.at < DIFF_CACHE_MS) return hit.value;

  // Cache the promise before awaiting git. A newer commit can replace it while this count runs.
  const at = Date.now();
  const value = diffCounts(worktree, baseRef).catch(() => {
    if (diffCache.get(task.id)?.value === value) diffCache.delete(task.id);
    return null;
  });
  const entry = { key, at: Infinity, value };
  diffCache.set(task.id, entry);
  const counts = await value;
  entry.at = at;
  return counts;
}

/**
 * Starts a background refresh of a task's diff counts when its card shows them, so the board
 * after an event or after the daemon starts does not wait for git.
 */
export async function warmDiffStats(engine: Engine, taskId: string): Promise<void> {
  const task = engine.store.tasks.get(taskId);
  if (task?.worktree_path == null || task.status === "cancelled") return;
  const project = engine.store.projects.get(task.project_id);
  if (project === null) return;
  const process = engine.processes.effective(project, task.process_id);
  if (stageOf(process, task.stage)?.card !== "working") return;
  await diffStats(task, project);
}

/**
 * The stages of several effective variants of one process, in process order: a stage only some
 * variants have (a project plugin's inserted stage) follows its predecessor in that variant.
 */
function unionStages(variants: readonly Process[]): Stage[] {
  const merged: Stage[] = [];
  for (const variant of variants) {
    let at = -1;
    for (const stage of variant.stages) {
      const found = merged.findIndex((candidate) => candidate.id === stage.id);
      if (found === -1) merged.splice((at += 1), 0, stage);
      else at = found;
    }
  }
  return merged;
}

/** Loaded once per read model: processes, projects and what every card needs. */
class ViewContext {
  readonly now = Date.now();
  readonly #processes = new Map<string, Process>();
  readonly #projects = new Map<string, Project>();
  readonly #runs = new Map<string, AgentRun | null>();
  #facts: ReadonlyMap<string, TaskEventFacts> = new Map();
  readonly engine: Engine;
  readonly manifests: readonly LoadedManifest[];
  readonly herdrEnabled: boolean;
  readonly #agentConfig: Config | null;

  constructor(engine: Engine, manifests: readonly LoadedManifest[], agentConfig: Config | null) {
    this.engine = engine;
    this.manifests = manifests;
    this.herdrEnabled = herdrFor(engine) !== null;
    this.#agentConfig = agentConfig;
    for (const project of engine.store.projects.list()) this.#projects.set(project.id, project);
  }

  static async create(engine: Engine): Promise<ViewContext> {
    const manifests = await enabledManifests(engine);
    const offersStarts = manifests.some(({ manifest }) =>
      manifest.actions?.some((action) => action.via === "agent"),
    );
    return new ViewContext(engine, manifests, offersStarts ? await readConfig(engine.home) : null);
  }

  actionAgent(task: Task): AvailableAction["agent"] {
    if (!this.#agentConfig || task.status !== "active") return;
    const stage = agentStage(this.process(task), task);
    if (!stage) return;
    const role = stage.role ?? "worker";
    const active = this.run(task);
    if (active?.role === role && active.state !== "idle") return;
    const settings = this.project(task.project_id).settings;
    const agents = resolveAgents(this.#agentConfig.agents, settings.agents, task.process_id);
    const runtimes = hostOf(this.engine).activeRuntimes(task.project_id);
    const choice = runtimeFor(agents, role, this.#agentConfig.herdr.enabled, runtimes);
    if (!choice) return;
    const provider = runtimes.find((entry) => entry.id === choice.kind);
    return {
      projectId: task.project_id,
      role,
      runtime: choice.kind,
      ...(provider && { providerName: provider.name }),
    };
  }

  project(id: string): Project {
    const project = this.#projects.get(id);
    if (project === undefined) throw new FctryError("not_found", `Project ${id} not found`);
    return project;
  }

  projects(): Project[] {
    return [...this.#projects.values()];
  }

  process(task: Task): Process {
    const key = `${task.project_id}\0${task.process_id}`;
    let process = this.#processes.get(key);
    if (process === undefined) {
      process = this.engine.processes.effective(this.project(task.project_id), task.process_id);
      this.#processes.set(key, process);
    }
    return process;
  }

  stage(task: Task): Stage | null {
    return stageOf(this.process(task), task.stage);
  }

  /** A board's card and Needs you row must describe the same request, even during a refresh. */
  run(task: Task): AgentRun | null {
    const id = task.agent?.runId;
    if (id === undefined) return null;
    let run = this.#runs.get(id);
    if (run === undefined) {
      const row = this.engine.store.agentRuns.get(id);
      run = row?.taskId === task.id && row.endedAt === null ? row : null;
      this.#runs.set(id, run);
    }
    return run;
  }

  loadFacts(tasks: readonly Task[]): void {
    this.#facts = this.engine.store.events.taskFacts(tasks.map((task) => task.id));
  }

  facts(task: Task): TaskEventFacts {
    const facts = this.#facts.get(task.id);
    if (facts === undefined) throw new FctryError("not_found", `Task ${task.id} not found`);
    return facts;
  }

  stale(task: Task): boolean {
    return (
      task.status === "active" &&
      !task.automation_held &&
      this.stage(task)?.driver === "agent" &&
      this.now - Date.parse(this.facts(task).lastEventAt) > STALE_MS &&
      task.agent?.runId === undefined &&
      task.agent?.herdrName === undefined
    );
  }

  isInFlight(task: Task): boolean {
    const stage = this.stage(task);
    return (
      task.status === "active" && !task.automation_held && stage !== null && isInFlightStage(stage)
    );
  }

  isWaiting(task: Task): boolean {
    return (
      task.status === "active" &&
      (task.automation_held === true || this.process(task).stages[0]?.id === task.stage)
    );
  }

  finishedRecently(task: Task): boolean {
    return (
      task.status === "done" &&
      task.finished_at !== null &&
      this.now - Date.parse(task.finished_at) <= RECENT_DAYS * DAY_MS
    );
  }
}

const AWAITING_REASONS: Readonly<Record<string, string>> = {
  spec: "Spec is ready for your approval",
  findings: "Findings are ready to triage",
  pr: "Ready to merge",
};

/** The detail tab of a human stage's card that shows what waits for the human. */
const AWAITING_TABS: Readonly<Record<string, readonly DetailTab[]>> = {
  spec: ["spec"],
  findings: ["review"],
  pr: ["changes", "review"],
};

/** The first of `preferred` the process shows, else its Activity tab, else its first tab. */
function tabOf(process: Process, preferred: readonly DetailTab[]): DetailTab {
  const tabs = process.detailTabs;
  return (
    preferred.find((tab) => tabs.includes(tab)) ??
    (tabs.includes("activity") ? "activity" : (tabs[0] ?? "ticket"))
  );
}

/** Why a task is under `Needs you`, since when, its button, and the detail tab that shows it. */
interface Attention extends TaskAttention {
  since: string;
  action: AttentionRow["action"];
}

/**
 * Why a task needs the human, one reason per task in the spec's order: escalated, paused, an
 * agent waiting for input, open questions, a human stage other than the process's first, a
 * pull request whose CI fails. Null when nothing waits for the human. `Needs you`, the cards and
 * the task detail all read it.
 */
function attentionOf(
  view: ViewContext,
  task: Task,
  decisions?: readonly Decision[],
): Attention | null {
  if (task.status === "done" || task.status === "cancelled") return null;
  const process = view.process(task);
  const facts = view.facts(task);
  if (task.status === "needs_human") {
    const reason = task.needs_human_reason ?? "The task needs a decision";
    const tab = reason.startsWith("Gate")
      ? tabOf(process, ["gates"])
      : reason.startsWith("Review")
        ? tabOf(process, ["review"])
        : tabOf(process, []);
    const since = facts.needsHumanAt ?? task.updated_at;
    return { source: "needs_human", reason, since, action: "open", tab };
  }
  if (task.status === "paused") {
    const handover = view.engine.store.handovers.latest(task.id);
    return {
      source: "paused",
      reason: handover?.body.summary ?? "",
      since: handover?.createdAt ?? task.updated_at,
      action: agentStage(process, task) === null ? "continue" : "resume",
      tab: tabOf(process, []),
    };
  }
  if (task.automation_held) {
    return {
      source: "awaiting_human",
      reason: `Automation on hold in ${view.stage(task)?.title ?? task.stage}`,
      since: task.updated_at,
      action: "open",
      tab: tabOf(process, []),
    };
  }
  if (task.agent?.state === "blocked") {
    const run = view.run(task);
    const request = run?.permissions[0];
    const question = run?.t3?.question?.questions[0];
    const reason = request
      ? `Approval requested: ${request.title.trim() || "Review the agent’s request"}`
      : question
        ? `T3 Code asks: ${question.question.trim() || question.header}`
        : run?.t3?.approval
          ? "Approval requested in T3 Code"
          : run?.capabilities.terminalAttach
            ? "The agent needs input in its terminal"
            : "Agent is waiting for input";
    return {
      source: "blocked",
      reason,
      since: facts.lastEventAt,
      action: request || question ? "answer" : "open",
      tab: tabOf(process, []),
    };
  }
  const open = (decisions ?? view.engine.store.decisions.listByTask(task.id)).filter(
    (decision) => decision.answer === null,
  );
  const oldest = open.at(-1);
  if (oldest !== undefined) {
    return {
      source: "awaiting_human",
      reason:
        open.length === 1
          ? "1 question waits for your answer"
          : `${String(open.length)} questions wait for your answer`,
      since: oldest.createdAt,
      action: "open",
      // Any task with a question has a Decisions tab, independent of the process's defaults.
      tab: "decisions",
    };
  }
  const stage = view.stage(task);
  const first = process.stages[0]?.id === task.stage;
  if (stage?.driver === "human" && stage.terminal !== true && !first) {
    return {
      source: "awaiting_human",
      reason: AWAITING_REASONS[stage.card] ?? `Waiting for you in ${stage.title}`,
      ...(stage.card === "pr" ? { mergePrompt: true } : {}),
      since: facts.enteredStageAt,
      action: "open",
      tab: tabOf(process, AWAITING_TABS[stage.card] ?? ["ticket"]),
    };
  }
  if (task.pr?.state === "open" && task.pr.ci === "failing") {
    return {
      source: "awaiting_human",
      reason: `CI fails on pull request #${String(task.pr.number)}`,
      since: facts.lastEventAt,
      action: "open",
      tab: tabOf(process, ["changes"]),
    };
  }
  return null;
}

/** `Needs you`, in the spec's order of sources, each oldest first. Each task appears once. */
function attentionRows(view: ViewContext, tasks: readonly Task[]): AttentionRow[] {
  const groups: Record<AttentionRow["source"], AttentionRow[]> = {
    needs_human: [],
    blocked: [],
    awaiting_human: [],
    paused: [],
  };
  for (const task of tasks) {
    const attention = attentionOf(view, task);
    if (attention === null) continue;
    const project = view.project(task.project_id);
    groups[attention.source].push({
      source: attention.source,
      taskId: task.id,
      stage: task.stage,
      projectId: project.id,
      projectName: project.name,
      area: areaOf(task.kind),
      title: task.title,
      reason: attention.reason,
      since: attention.since,
      action: attention.action,
      ...(attention.source === "blocked" && task.agent?.runId !== undefined
        ? { runId: task.agent.runId }
        : {}),
    });
  }
  const bySince = (a: AttentionRow, b: AttentionRow) =>
    a.since < b.since ? -1 : a.since > b.since ? 1 : 0;
  return [
    ...groups.needs_human.sort(bySince),
    ...groups.blocked.sort(bySince),
    ...groups.awaiting_human.sort(bySince),
    ...groups.paused.sort(bySince),
  ];
}

const LAMP: Readonly<Record<GateRun["checks"][number]["status"], LampState>> = {
  pass: "ok",
  fail: "fail",
  skip: "skip",
  run: "run",
  wait: "wait",
};

export function gateSummary(run: GateRun | null): GateSummary | null {
  if (run === null) return null;
  return {
    runId: run.id,
    green: run.green,
    failed: run.checks.filter((check) => check.status === "fail").map((check) => check.id),
    running: run.checks.find((check) => check.status === "run")?.id ?? null,
    lamps: run.checks.map((check) => ({ id: check.id, state: LAMP[check.status] })),
    finishedAt: run.finishedAt,
  };
}

async function cardOf(view: ViewContext, task: Task): Promise<Card> {
  const { engine } = view;
  const project = view.project(task.project_id);
  const process = view.process(task);
  const stage = view.stage(task);
  const facts = view.facts(task);
  const spec = parsedSpec(task);
  const criteria = spec?.ok === true ? spec.spec.criteria : [];
  const gate = engine.store.gateRuns.latest(task.id);
  const proofs = criteria.length === 0 ? [] : engine.store.proofs.listByTask(task.id);
  // Only a validating card shows proof progress. Compare it to the live change, not a
  // previous run that may have checked different files.
  const proofKey =
    stage?.card === "gates" && proofs.length > 0
      ? await currentChangeKey(task, project).catch(() => null)
      : (gate?.changeKey ?? null);
  const passing = criteria.filter((criterion) => passingProof(criterion, proofs, proofKey)).length;
  const reviews = engine.store.reviews.listByTask(task.id);
  const latestReview = reviews.at(-1);
  const counts = { blocker: 0, major: 0, minor: 0, nit: 0 };
  for (const finding of latestReview?.findings ?? []) counts[finding.severity] += 1;
  const handover = task.status === "paused" ? engine.store.handovers.latest(task.id) : null;
  const diff = stage?.card === "working" ? await diffStats(task, project) : null;
  const reviewInput =
    task.process_id === "core/review" ? reviewInputSchema.safeParse(task.input) : null;
  const decisions =
    task.kind === "refine"
      ? engine.store.decisions.listByTask(task.id).reduce(
          (sum, decision) =>
            decision.answer === null
              ? sum
              : {
                  decisions: sum.decisions + (decision.kind === "decision" ? 1 : 0),
                  terms: sum.terms + (decision.kind === "term" ? 1 : 0),
                  adrs: sum.adrs + (decision.kind === "adr" ? 1 : 0),
                },
          { decisions: 0, terms: 0, adrs: 0 },
        )
      : null;
  const attention = attentionOf(view, task);
  const update = maintainInputSchema.safeParse(task.input);
  const launch = agentStage(process, task);
  return {
    id: task.id,
    projectId: project.id,
    projectName: project.name,
    kind: task.kind,
    process: task.process_id,
    stage: task.stage,
    ...(launch === null ? {} : { agentRole: launch.role ?? "worker" }),
    card: stage?.card ?? "ticket",
    status: task.status,
    title: task.title,
    priority: task.priority,
    createdAt: task.created_at,
    startedAt: task.started_at,
    finishedAt: task.finished_at,
    enteredStageAt: facts.enteredStageAt,
    leadTimeHours:
      task.started_at === null || task.finished_at === null
        ? null
        : Math.max(0, Date.parse(task.finished_at) - Date.parse(task.started_at)) / HOUR_MS,
    fixRound: task.fix_rounds,
    redRound: task.red_rounds,
    maxFixRounds: process.limits.maxFixRounds,
    agent:
      task.agent === null
        ? null
        : {
            label: task.agent.label,
            harness: task.agent.harness,
            state: task.agent.state ?? null,
            herdrName: task.agent.herdrName ?? null,
            ...(task.agent.runId === undefined ? {} : { runId: task.agent.runId }),
            ...(task.agent.run === undefined ? {} : { run: task.agent.run }),
          },
    stale: view.stale(task),
    agentAttached: agentAttached(engine, task, stage),
    hasActivityTab: process.detailTabs.includes("activity"),
    paused:
      handover === null
        ? null
        : { at: handover.createdAt, summary: handover.body.summary, by: handover.by },
    needsHumanReason: task.needs_human_reason,
    ticket:
      task.ticket === null
        ? null
        : { source: task.ticket.source, title: task.ticket.title, body: task.ticket.body },
    spec:
      spec === null
        ? null
        : {
            goal: spec.ok ? spec.spec.goal : null,
            criteria: criteria.length,
            scopeGlobs: spec.ok ? spec.spec.scopeGlobs.length : 0,
            valid: spec.ok,
            frozen: task.spec_frozen_hash !== null,
          },
    diff,
    gate: gateSummary(gate),
    proofs: { passing, total: criteria.length },
    review:
      latestReview === undefined
        ? null
        : {
            round: reviewRound(engine, task, process),
            maxRounds: process.limits.maxFixRounds + 1,
            counts,
            answered: latestReview.findings.filter((finding) => finding.resolution !== null).length,
            total: latestReview.findings.length,
          },
    pr:
      task.pr === null
        ? null
        : {
            number: task.pr.number,
            url: task.pr.url,
            state: task.pr.state,
            ci: task.pr.ci ?? "unknown",
            comments: task.pr.comments ?? null,
            checks: task.pr.checks ?? [],
            conflicts: task.pr.conflicts ?? false,
            behind: task.pr.behind ?? 0,
            mergeable: task.pr.mergeable === true,
          },
    openFeedback: engine.store.feedback.listByTask(task.id, { open: true }).length,
    decisions,
    update: update.success
      ? {
          ecosystem: update.data.update.ecosystem,
          package: update.data.update.package,
          from: update.data.update.from,
          to: update.data.update.to,
          semver: update.data.update.semver,
        }
      : null,
    reviewPr:
      reviewInput?.success === true
        ? {
            number: reviewInput.data.pr.number,
            url: reviewInput.data.pr.url,
            title: reviewInput.data.pr.title,
            author: reviewInput.data.pr.author,
          }
        : null,
    actions: availableActions(
      view.manifests,
      task,
      "card",
      view.herdrEnabled,
      engine.commands,
      view.actionAgent(task),
    ),
    attention:
      attention === null
        ? null
        : {
            source: attention.source,
            reason: attention.reason,
            ...(attention.mergePrompt ? { mergePrompt: true } : {}),
          },
  };
}

/**
 * Non-terminal cards: those that need the human (`waiting`) first, then by priority, then by age;
 * terminal ones newest first.
 */
function columnOrder(terminal: boolean, waiting: ReadonlySet<string>) {
  return (a: Task, b: Task): number => {
    if (terminal) {
      const at = a.finished_at ?? a.updated_at;
      const bt = b.finished_at ?? b.updated_at;
      return at < bt ? 1 : at > bt ? -1 : 0;
    }
    return (
      Number(waiting.has(b.id)) - Number(waiting.has(a.id)) ||
      a.priority - b.priority ||
      (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0)
    );
  };
}

function visibleTasks(engine: Engine, projectId: string | undefined): Task[] {
  return engine.store.tasks
    .list(projectId === undefined ? {} : { projectId })
    .filter((task) => task.status !== "cancelled");
}

export async function boardOf(
  engine: Engine,
  input: { area: Area; project?: string | undefined; process?: string | undefined },
): Promise<Board> {
  const view = await ViewContext.create(engine);
  if (input.project !== undefined) view.project(input.project);
  const infos = engine.processes
    .list(input.project)
    .filter((info) => info.process.kind === input.area);
  const chosen =
    input.process === undefined ? infos[0] : infos.find((info) => info.ref === input.process);
  if (chosen === undefined) {
    throw new FctryError(
      "not_found",
      input.process === undefined
        ? `No process of area ${input.area}`
        : `Process ${input.process} is not part of ${input.area}`,
    );
  }
  const areaTasks = visibleTasks(engine, input.project).filter(
    (task) => areaOf(task.kind) === input.area,
  );
  const processTasks = areaTasks.filter((task) => task.process_id === chosen.ref);
  view.loadFacts(processTasks);
  // Without a project the columns cover every shown task, including stages a project plugin inserted.
  const projectIds =
    input.project === undefined
      ? [...new Set(processTasks.map((task) => task.project_id))]
      : [input.project];
  const stages = unionStages([
    engine.processes.effective(input.project ?? "", chosen.ref),
    ...projectIds.map((projectId) =>
      engine.processes.effective(view.project(projectId), chosen.ref),
    ),
  ]);
  // The rail and the summary both cover the selected process (the area's first by default).
  const needsYou = attentionRows(view, processTasks);
  const waiting = new Set(needsYou.map((row) => row.taskId));
  const columns: Board["columns"] = [];
  for (const stage of stages) {
    const terminal = stage.terminal === true;
    const tasks = processTasks
      .filter((task) => task.stage === stage.id)
      .sort(columnOrder(terminal, waiting));
    const cards = await Promise.all(tasks.map((task) => cardOf(view, task)));
    columns.push({
      stage: {
        id: stage.id,
        title: stage.title,
        card: stage.card,
        driver: stage.driver ?? null,
        terminal,
      },
      cards,
    });
  }
  return {
    area: input.area,
    projectId: input.project ?? null,
    processes: infos.map((info) => ({ ref: info.ref, title: info.process.title })),
    process: chosen.ref,
    summary: {
      needsYou: needsYou.length,
      inFlight: processTasks.filter((task) => view.isInFlight(task)).length,
      finishedLast7Days: processTasks.filter((task) => view.finishedRecently(task)).length,
    },
    needsYou,
    columns,
    actions: boardActions(view.manifests, chosen.ref, input.project ?? null, engine.commands),
  };
}

export async function dashboardOf(
  engine: Engine,
  projectId: string | undefined,
): Promise<Dashboard> {
  const view = await ViewContext.create(engine);
  if (projectId !== undefined) view.project(projectId);
  const tasks = visibleTasks(engine, projectId);
  const open = tasks.filter((task) => task.status !== "done");
  view.loadFacts(open);
  const needsYou = attentionRows(view, open);
  const areaCounts = { review: 0, refine: 0, build: 0, maintain: 0 };
  for (const row of needsYou) if (row.area !== null) areaCounts[row.area] += 1;
  const projects = view
    .projects()
    .filter((project) => projectId === undefined || project.id === projectId);
  const inFlight = projects.map((project) => {
    const cell = (area: Area) => {
      const own = open.filter(
        (task) => task.project_id === project.id && areaOf(task.kind) === area,
      );
      return {
        inFlight: own.filter((task) => view.isInFlight(task)).length,
        waiting: own.filter((task) => view.isWaiting(task)).length,
      };
    };
    return {
      projectId: project.id,
      projectName: project.name,
      cells: {
        review: cell("review"),
        refine: cell("refine"),
        build: cell("build"),
        maintain: cell("maintain"),
      },
    };
  });
  const finished = tasks.filter((task) => view.finishedRecently(task));
  /** Home's `merged`: tasks that finished in a `merged` stage (build and maintain). */
  const merged = finished.filter((task) => task.stage === "merged").length;
  const leadTimes = finished.flatMap((task) =>
    task.started_at === null || task.finished_at === null
      ? []
      : [Math.max(0, Date.parse(task.finished_at) - Date.parse(task.started_at)) / HOUR_MS],
  );
  const reviewed = finished
    .filter((task) => task.kind === "build")
    .map((task) => engine.store.reviews.listByTask(task.id))
    .filter((reviews) => reviews.length > 0);
  const from = new Date(view.now - RECENT_DAYS * DAY_MS).toISOString();
  const escalated = new Set(
    engine.store.events
      .list({
        types: ["task.needs_human"],
        from,
        ...(projectId === undefined ? {} : { projectId }),
      })
      .map((event) => event.taskId),
  );
  return {
    projectId: projectId ?? null,
    needsYou,
    areaCounts,
    inFlight,
    lastDays: {
      days: RECENT_DAYS,
      merged,
      medianLeadTimeHours: percentile(leadTimes, 50),
      firstPassReviewRate: ratio(
        reviewed.filter((reviews) => reviews[0]?.verdict === "approve").length,
        reviewed.length,
      ),
      escalated: escalated.size,
    },
    openErrors: engine.store.errors.list({
      resolved: false,
      ...(projectId === undefined ? {} : { projectId }),
    }).length,
  };
}

/** What happens next, for a human: no tool names, no skills. */
function humanNext(
  engine: Engine,
  { task, process }: Loaded,
  gate: GateRun | null,
  stale: boolean,
  attention: TaskAttention | null,
): string {
  const stage = stageOf(process, task.stage);
  if (task.status === "needs_human") {
    return `Needs you: ${task.needs_human_reason ?? "the task needs a decision"}.`;
  }
  if (task.status === "paused") {
    return agentStage(process, task) === null
      ? "Paused. Continue the task to return to this stage."
      : "Paused. Resume the agent to pick up the handover.";
  }
  if (task.status === "cancelled") return "Cancelled.";
  if (stage === null) return `Stage ${task.stage} is not part of ${process.title}.`;
  if (task.status === "done" || stage.terminal === true) return `${stage.title}.`;
  if (task.automation_held) return "Automation on hold. Use Move task… to continue.";
  if (attention?.tab === "decisions") return `Needs you: ${attention.reason}.`;
  if (attention?.source === "blocked") return attention.reason;
  if (task.agent?.runId !== undefined) {
    if (task.agent.run?.phase === "starting") return "Agent starting.";
    if (task.agent.run?.phase === "pausing") return "Agent writing a handover.";
    if (task.agent.state === "idle") return "Agent idle. Send a message to continue.";
    if (task.agent.state === "unknown")
      return task.agent.run?.runtime === "t3"
        ? "Checking the connection to T3 Code. Open Agents for details."
        : "Agent status unknown. Check the terminal.";
    if (stage.driver === "human") return "Agent working.";
  }
  if (stage.driver === "human") {
    if (
      task.stage === "ready" &&
      task.process_id === "core/build" &&
      task.input?.manualStart === true &&
      !task.started_at
    )
      return "Automatic start is off for this task. Start the agent when the spec is ready.";
    return AWAITING_REASONS[stage.card] ?? `Waiting for you in ${stage.title}`;
  }
  if (stage.driver === "system") {
    return gate?.green === null ? "Gate running." : "Waiting for the gate.";
  }
  if (stage.card === "pr") return "Waiting for the pull request to merge.";
  if (stale || !agentAttached(engine, task, stage)) {
    return "No agent attached.";
  }
  const session = engine.store.sessions.listOpen(task.id, stage.role ?? "worker").at(-1);
  // A run can stop before it takes over a pre-existing, anonymous session.
  // Its saved launcher label no longer identifies a working agent.
  if (!session?.agentLabel && task.agent?.run && !task.agent.runId) {
    return `A session is open in ${stage.title}.`;
  }
  const label =
    session?.agentLabel ?? (task.agent?.runId ? "An agent" : (task.agent?.label ?? "An agent"));
  return task.agent?.state === "working"
    ? `${label} is working on ${stage.title}.`
    : `${label} is attached to ${stage.title}.`;
}

export async function taskDetail(engine: Engine, id: string): Promise<TaskDetail> {
  const loaded = load(engine, id);
  const { task, project, process } = loaded;
  const view = await ViewContext.create(engine);
  view.loadFacts([task]);
  const role = stageOf(process, task.stage)?.role ?? "worker";
  const gate = engine.store.gateRuns.latest(task.id);
  const decisions = engine.store.decisions.listByTask(task.id);
  const found = attentionOf(view, task, decisions);
  const attention =
    found === null ? null : { source: found.source, reason: found.reason, tab: found.tab };
  const parent = task.parent_task_id === null ? null : engine.store.tasks.get(task.parent_task_id);
  return {
    ...task,
    process,
    project,
    area: areaOf(task.kind),
    sessions: engine.store.sessions.listByTask(task.id),
    handovers: engine.store.handovers.listByTask(task.id),
    feedback: engine.store.feedback.listByTask(task.id),
    ...(decisions.length > 0 ? { hasDecisions: true } : {}),
    events: engine.store.events.pageByTask(task.id, TASK_GET_EVENTS),
    eventCount: engine.store.events.countByTask(task.id),
    gate,
    reviewRound: reviewRound(engine, task, process),
    enteredStageAt: view.facts(task).enteredStageAt,
    stale: view.stale(task),
    agentAttached: agentAttached(engine, task, stageOf(process, task.stage)),
    next: nextFor(engine, loaded, role, false),
    humanNext: humanNext(engine, loaded, gate, view.stale(task), attention),
    actions: availableActions(
      view.manifests,
      task,
      "detail",
      view.herdrEnabled,
      engine.commands,
      view.actionAgent(task),
    ),
    parent:
      parent === null ? null : { id: parent.id, title: parent.title, area: areaOf(parent.kind) },
    children: engine.store.tasks
      .list({ parentTaskId: task.id })
      .map((child) => ({ id: child.id, title: child.title, area: areaOf(child.kind) })),
    attention,
  };
}
