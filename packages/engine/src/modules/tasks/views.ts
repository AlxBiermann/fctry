import {
  AREAS,
  FctryError,
  isInFlightStage,
  maintainInputSchema,
  percentile,
  ratio,
  stageOf,
} from "@fctry/core";
import type {
  Area,
  AttentionRow,
  Board,
  Card,
  Dashboard,
  GateRun,
  GateSummary,
  LampState,
  Process,
  Project,
  Stage,
  Task,
  TaskDetail,
} from "@fctry/core";
import { changesRequestedCount, load, parsedSpec } from "../../flow.ts";
import type { Engine } from "../../types.ts";
import { availableActions, enabledManifests } from "./actions.ts";
import type { LoadedManifest } from "./actions.ts";
import { nextFor } from "./brief.ts";
import { readConfig } from "./config.ts";
import { diffFiles } from "./diff.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** An agent stage without an event for this long and without a live herdr agent is stale. */
const STALE_MS = 30 * 60_000;
/** Home's `Last 7 days` and the board summary's `merged in 7 days`. */
const RECENT_DAYS = 7;

export function areaOf(kind: string): Area | null {
  return (AREAS as readonly string[]).includes(kind) ? (kind as Area) : null;
}

/**
 * The review currently awaited or under way in this cycle: 1 + the `changes-requested` reviews
 * since the last `task.resolved` or `feedback.added` event (the count the escalation rule uses),
 * at most `maxFixRounds + 1`.
 */
function reviewRound(engine: Engine, task: Task, process: Process): number {
  return Math.min(process.limits.maxFixRounds + 1, 1 + changesRequestedCount(engine, task.id));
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
  readonly #facts = new Map<
    string,
    { enteredStageAt: string; lastEventAt: string; needsHumanAt: string | null }
  >();
  readonly engine: Engine;
  readonly manifests: readonly LoadedManifest[];
  readonly herdrEnabled: boolean;

  constructor(engine: Engine, manifests: readonly LoadedManifest[], herdrEnabled: boolean) {
    this.engine = engine;
    this.manifests = manifests;
    this.herdrEnabled = herdrEnabled;
    for (const project of engine.store.projects.list()) this.#projects.set(project.id, project);
  }

  static async create(engine: Engine): Promise<ViewContext> {
    const config = await readConfig(engine.home);
    return new ViewContext(engine, await enabledManifests(engine), config.herdr.enabled);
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
      process = this.engine.processes.effective(task.project_id, task.process_id);
      this.#processes.set(key, process);
    }
    return process;
  }

  stage(task: Task): Stage | null {
    return stageOf(this.process(task), task.stage);
  }

  /** When the task entered its stage, its latest event, and when it last asked for a human. */
  facts(task: Task) {
    let facts = this.#facts.get(task.id);
    if (facts === undefined) {
      const events = this.engine.store.events.listByTask(task.id);
      let enteredStageAt = task.created_at;
      let needsHumanAt: string | null = null;
      for (const event of events) {
        if (event.type === "task.stage_changed" && event.data.to === task.stage) {
          enteredStageAt = event.ts;
        }
        if (event.type === "task.needs_human") needsHumanAt = event.ts;
      }
      facts = { enteredStageAt, lastEventAt: events.at(-1)?.ts ?? task.updated_at, needsHumanAt };
      this.#facts.set(task.id, facts);
    }
    return facts;
  }

  stale(task: Task): boolean {
    return (
      task.status === "active" &&
      this.stage(task)?.driver === "agent" &&
      this.now - Date.parse(this.facts(task).lastEventAt) > STALE_MS &&
      task.agent?.herdrName === undefined
    );
  }

  isInFlight(task: Task): boolean {
    const stage = this.stage(task);
    return task.status === "active" && stage !== null && isInFlightStage(stage);
  }

  isWaiting(task: Task): boolean {
    return task.status === "active" && this.process(task).stages[0]?.id === task.stage;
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

/**
 * `Needs you`, in the spec's order: escalated tasks, agents waiting for input, tasks in a human
 * stage other than their process's first, paused tasks. Each task appears once.
 */
function attentionRows(view: ViewContext, tasks: readonly Task[]): AttentionRow[] {
  const groups: Record<AttentionRow["source"], AttentionRow[]> = {
    needs_human: [],
    blocked: [],
    awaiting_human: [],
    paused: [],
  };
  for (const task of tasks) {
    const project = view.project(task.project_id);
    const base = {
      taskId: task.id,
      projectId: project.id,
      projectName: project.name,
      area: areaOf(task.kind),
      title: task.title,
    };
    const facts = view.facts(task);
    if (task.status === "needs_human") {
      groups.needs_human.push({
        ...base,
        source: "needs_human",
        reason: task.needs_human_reason ?? "The task needs a decision",
        since: facts.needsHumanAt ?? task.updated_at,
        action: "open",
      });
      continue;
    }
    if (task.status === "paused") {
      const handover = view.engine.store.handovers.latest(task.id);
      groups.paused.push({
        ...base,
        source: "paused",
        reason: handover?.body.summary ?? "",
        since: handover?.createdAt ?? task.updated_at,
        action: "continue",
      });
      continue;
    }
    if (task.status !== "active") continue;
    if (task.agent?.state === "blocked") {
      groups.blocked.push({
        ...base,
        source: "blocked",
        reason: "Agent is waiting for input",
        since: facts.lastEventAt,
        action: "open",
      });
      continue;
    }
    const stage = view.stage(task);
    const first = view.process(task).stages[0]?.id === task.stage;
    if (stage?.driver === "human" && stage.terminal !== true && !first) {
      groups.awaiting_human.push({
        ...base,
        source: "awaiting_human",
        reason: AWAITING_REASONS[stage.card] ?? `Waiting for you in ${stage.title}`,
        since: facts.enteredStageAt,
        action: "open",
      });
    }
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
  const proofs = engine.store.proofs.listByTask(task.id);
  const proofKey = gate?.changeKey;
  const passing = criteria.filter((criterion) =>
    proofs.some(
      (proof) =>
        proof.criterionId === criterion.id &&
        proof.passed &&
        (proofKey === undefined || proof.changeKey === proofKey),
    ),
  ).length;
  const reviews = engine.store.reviews.listByTask(task.id);
  const latestReview = reviews.at(-1);
  const counts = { blocker: 0, major: 0, minor: 0, nit: 0 };
  for (const finding of latestReview?.findings ?? []) counts[finding.severity] += 1;
  const handover = task.status === "paused" ? engine.store.handovers.latest(task.id) : null;
  let diff: Card["diff"] = null;
  if (stage?.card === "working" && task.worktree_path !== null) {
    try {
      const { files } = await diffFiles(task.worktree_path, task, project);
      diff = {
        added: files.reduce((sum, file) => sum + file.added, 0),
        removed: files.reduce((sum, file) => sum + file.removed, 0),
        files: files.length,
      };
    } catch {
      // A worktree git cannot read (removed by hand, broken base ref) shows no counts.
      diff = null;
    }
  }
  const decisions =
    task.kind === "refine"
      ? engine.store.decisions.listByTask(task.id).reduce(
          (sum, decision) => ({
            decisions: sum.decisions + (decision.kind === "decision" ? 1 : 0),
            terms: sum.terms + (decision.kind === "term" ? 1 : 0),
            adrs: sum.adrs + (decision.kind === "adr" ? 1 : 0),
          }),
          { decisions: 0, terms: 0, adrs: 0 },
        )
      : null;
  const update = maintainInputSchema.safeParse(task.input);
  return {
    id: task.id,
    projectId: project.id,
    projectName: project.name,
    kind: task.kind,
    process: task.process_id,
    stage: task.stage,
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
          },
    stale: view.stale(task),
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
          },
    openFeedback: engine.store.feedback.listByTask(task.id, { open: true }).length,
    decisions,
    update: update.success
      ? {
          package: update.data.update.package,
          from: update.data.update.from,
          to: update.data.update.to,
          semver: update.data.update.semver,
        }
      : null,
    actions: availableActions(view.manifests, task, view.herdrEnabled),
  };
}

/** Non-terminal cards by priority then age; terminal ones newest first. */
function columnOrder(terminal: boolean) {
  return (a: Task, b: Task): number => {
    if (terminal) {
      const at = a.finished_at ?? a.updated_at;
      const bt = b.finished_at ?? b.updated_at;
      return at < bt ? 1 : at > bt ? -1 : 0;
    }
    return (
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
  // Without a project the columns cover every shown task, including stages a project plugin inserted.
  const projectIds =
    input.project === undefined
      ? [...new Set(processTasks.map((task) => task.project_id))]
      : [input.project];
  const stages = unionStages([
    engine.processes.effective(input.project ?? "", chosen.ref),
    ...projectIds.map((projectId) => engine.processes.effective(projectId, chosen.ref)),
  ]);
  const columns: Board["columns"] = [];
  for (const stage of stages) {
    const terminal = stage.terminal === true;
    const tasks = processTasks
      .filter((task) => task.stage === stage.id)
      .sort(columnOrder(terminal));
    const cards: Card[] = [];
    for (const task of tasks) cards.push(await cardOf(view, task));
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
  const needsYou = attentionRows(view, areaTasks);
  return {
    area: input.area,
    projectId: input.project ?? null,
    processes: infos.map((info) => ({ ref: info.ref, title: info.process.title })),
    process: chosen.ref,
    summary: {
      needsYou: needsYou.length,
      inFlight: areaTasks.filter((task) => view.isInFlight(task)).length,
      finishedLast7Days: areaTasks.filter((task) => view.finishedRecently(task)).length,
    },
    needsYou,
    columns,
  };
}

export async function dashboardOf(
  engine: Engine,
  projectId: string | undefined,
): Promise<Dashboard> {
  const view = await ViewContext.create(engine);
  if (projectId !== undefined) view.project(projectId);
  const tasks = visibleTasks(engine, projectId);
  const needsYou = attentionRows(view, tasks);
  const areaCounts = { review: 0, refine: 0, build: 0, maintain: 0 };
  for (const row of needsYou) if (row.area !== null) areaCounts[row.area] += 1;
  const projects = view
    .projects()
    .filter((project) => projectId === undefined || project.id === projectId);
  const inFlight = projects.map((project) => {
    const cell = (area: Area) => {
      const own = tasks.filter(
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

export async function taskDetail(engine: Engine, id: string): Promise<TaskDetail> {
  const loaded = load(engine, id);
  const { task, project, process } = loaded;
  const view = await ViewContext.create(engine);
  const role = stageOf(process, task.stage)?.role ?? "worker";
  return {
    ...task,
    process,
    project,
    area: areaOf(task.kind),
    sessions: engine.store.sessions.listByTask(task.id),
    handovers: engine.store.handovers.listByTask(task.id),
    feedback: engine.store.feedback.listByTask(task.id),
    events: engine.store.events.listByTask(task.id).reverse(),
    gate: engine.store.gateRuns.latest(task.id),
    reviewRound: reviewRound(engine, task, process),
    enteredStageAt: view.facts(task).enteredStageAt,
    stale: view.stale(task),
    next: nextFor(engine, loaded, role, false),
    actions: availableActions(view.manifests, task, view.herdrEnabled),
  };
}
