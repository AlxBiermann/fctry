import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  AREAS,
  FctryError,
  TASK_GET_EVENTS,
  isInFlightStage,
  maintainInputSchema,
  reviewInputSchema,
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
import { baseRefOf, load, parsedSpec } from "../../flow.ts";
import type { Loaded } from "../../flow.ts";
import type { Engine } from "../../types.ts";
import { availableActions, boardActions, enabledManifests } from "./actions.ts";
import type { LoadedManifest } from "./actions.ts";
import { nextFor } from "./brief.ts";
import { readConfig } from "./config.ts";
import { diffCounts } from "./diff.ts";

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
 * The review round to show. In a reviewer stage with no review submitted since the task entered
 * it: the review awaited, 1 + the `changes-requested` reviews since the last `task.resolved` or
 * `feedback.added` event (the count the escalation rule uses). Otherwise the round of the latest
 * review submitted in that cycle (at least 1). Never above `maxFixRounds + 1`.
 */
/** An agent holds an open session in the stage's role, or one lives in herdr for the task. */
function agentAttached(engine: Engine, task: Task, stage: Stage): boolean {
  return (
    task.agent?.herdrName !== undefined ||
    engine.store.sessions.listOpen(task.id, stage.role ?? "worker").length > 0
  );
}

function reviewRound(engine: Engine, task: Task, process: Process): number {
  let changes = 0;
  let submitted = 0;
  let entered = 0;
  let latestReview = 0;
  for (const event of engine.store.events.listByTask(task.id)) {
    if (event.type === "task.resolved" || event.type === "feedback.added") {
      changes = 0;
      submitted = 0;
    } else if (event.type === "review.submitted") {
      submitted += 1;
      latestReview = event.id;
      if (event.data.verdict === "changes-requested") changes += 1;
    } else if (event.type === "task.stage_changed" && event.data.to === task.stage) {
      entered = event.id;
    }
  }
  const awaiting = stageOf(process, task.stage)?.role === "reviewer" && latestReview < entered;
  const round = awaiting || submitted === 0 ? 1 + changes : submitted;
  return Math.min(process.limits.maxFixRounds + 1, round);
}

/** Diff counts of a worktree per task, reused while nothing that could change them moved. */
const diffCache = new Map<string, { key: string; at: number; value: Card["diff"] }>();
/** Refreshes under way per task. */
const diffRefreshes = new Map<string, Promise<Card["diff"]>>();
/** Untracked edits change no git file; counts older than this are refreshed regardless. */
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
  const mtime = async (file: string) =>
    (await stat(join(gitDir, file)).catch(() => null))?.mtimeMs ?? 0;
  return `${String(await mtime("index"))}:${String(await mtime(join("logs", "HEAD")))}`;
}

function refreshDiff(task: Task, project: Project, worktree: string): Promise<Card["diff"]> {
  const running = diffRefreshes.get(task.id);
  if (running !== undefined) return running;
  const refresh = (async () => {
    try {
      const key = await diffKey(worktree);
      const value = await diffCounts(worktree, baseRefOf(task, project));
      diffCache.set(task.id, { key, at: Date.now(), value });
      return value;
    } catch {
      // A worktree git cannot read (removed by hand, broken base ref) shows no counts.
      diffCache.delete(task.id);
      return null;
    } finally {
      diffRefreshes.delete(task.id);
    }
  })();
  diffRefreshes.set(task.id, refresh);
  return refresh;
}

/**
 * `+added -removed in files` of a task's worktree for its card. A cached count is used while the
 * index and HEAD reflog are unchanged and it is younger than `DIFF_CACHE_MS`; once older (only
 * untracked edits can have changed it) it is shown while a refresh runs in the background. A
 * refresh already under way is awaited first; a changed index or HEAD reflog is then recounted.
 */
async function diffStats(task: Task, project: Project): Promise<Card["diff"]> {
  const worktree = task.worktree_path;
  if (worktree === null) return null;
  // A refresh under way may have read the worktree before its latest commit: wait for it, then
  // compare its key with the worktree's like any cached count.
  await diffRefreshes.get(task.id);
  const hit = diffCache.get(task.id);
  if (hit === undefined) return refreshDiff(task, project, worktree);
  const key = await diffKey(worktree).catch(() => null);
  // A commit, checkout or staging changed the key: the cached counts are wrong, wait for new ones.
  if (key !== hit.key) return refreshDiff(task, project, worktree);
  if (Date.now() - hit.at < DIFF_CACHE_MS) return hit.value;
  void refreshDiff(task, project, worktree);
  return hit.value;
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
  const process = engine.processes.effective(project.id, task.process_id);
  if (stageOf(process, task.stage)?.card !== "working") return;
  await refreshDiff(task, project, task.worktree_path);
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
    {
      enteredStageAt: string;
      lastEventAt: string;
      needsHumanAt: string | null;
    }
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
      const last = events.at(-1);
      facts = {
        enteredStageAt,
        lastEventAt: last?.ts ?? task.updated_at,
        needsHumanAt,
      };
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
function attentionOf(view: ViewContext, task: Task): Attention | null {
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
      action: "continue",
      tab: tabOf(process, []),
    };
  }
  if (task.status !== "active") return null;
  if (task.agent?.state === "blocked") {
    return {
      source: "blocked",
      reason: "Agent is waiting for input",
      since: facts.lastEventAt,
      action: "open",
      tab: tabOf(process, []),
    };
  }
  const open = view.engine.store.decisions
    .listByTask(task.id)
    .filter((decision) => decision.answer === null);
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
      tab: tabOf(process, ["decisions"]),
    };
  }
  const stage = view.stage(task);
  const first = process.stages[0]?.id === task.stage;
  if (stage?.driver === "human" && stage.terminal !== true && !first) {
    return {
      source: "awaiting_human",
      reason: AWAITING_REASONS[stage.card] ?? `Waiting for you in ${stage.title}`,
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
      projectId: project.id,
      projectName: project.name,
      area: areaOf(task.kind),
      title: task.title,
      reason: attention.reason,
      since: attention.since,
      action: attention.action,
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
    agentAttached: stage?.driver === "agent" && agentAttached(engine, task, stage),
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
    reviewPr:
      reviewInput?.success === true
        ? {
            number: reviewInput.data.pr.number,
            url: reviewInput.data.pr.url,
            title: reviewInput.data.pr.title,
            author: reviewInput.data.pr.author,
          }
        : null,
    actions: availableActions(view.manifests, task, "card", view.herdrEnabled, engine.commands),
    attention: attention === null ? null : { source: attention.source, reason: attention.reason },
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
  // The rail and the summary both cover the selected process (the area's first by default).
  const needsYou = attentionRows(view, processTasks);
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
  if (task.status === "paused") return "Paused. Continue the task to resume.";
  if (task.status === "cancelled") return "Cancelled.";
  if (stage === null) return `Stage ${task.stage} is not part of ${process.title}.`;
  if (task.status === "done" || stage.terminal === true) return `${stage.title}.`;
  if (attention?.tab === "decisions") return `Needs you: ${attention.reason}.`;
  if (stage.driver === "human") {
    return AWAITING_REASONS[stage.card] ?? `Waiting for you in ${stage.title}`;
  }
  if (stage.driver === "system") {
    return gate !== null && gate.green === null ? "Gate running." : "Waiting for the gate.";
  }
  if (stage.card === "pr") return "Waiting for the pull request to merge.";
  if (stale || !agentAttached(engine, task, stage)) {
    return "No agent attached. Start or continue the task.";
  }
  const session = engine.store.sessions.listOpen(task.id, stage.role ?? "worker").at(-1);
  const label = session?.agentLabel ?? task.agent?.label ?? "An agent";
  return `${label} is working on ${stage.title}.`;
}

export async function taskDetail(engine: Engine, id: string): Promise<TaskDetail> {
  const loaded = load(engine, id);
  const { task, project, process } = loaded;
  const view = await ViewContext.create(engine);
  const role = stageOf(process, task.stage)?.role ?? "worker";
  const gate = engine.store.gateRuns.latest(task.id);
  const found = attentionOf(view, task);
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
    events: engine.store.events.pageByTask(task.id, TASK_GET_EVENTS),
    eventCount: engine.store.events.countByTask(task.id),
    gate,
    reviewRound: reviewRound(engine, task, process),
    enteredStageAt: view.facts(task).enteredStageAt,
    stale: view.stale(task),
    next: nextFor(engine, loaded, role, false),
    humanNext: humanNext(engine, loaded, gate, view.stale(task), attention),
    actions: availableActions(view.manifests, task, "detail", view.herdrEnabled, engine.commands),
    parent:
      parent === null ? null : { id: parent.id, title: parent.title, area: areaOf(parent.kind) },
    children: engine.store.tasks
      .list({ parentTaskId: task.id })
      .map((child) => ({ id: child.id, title: child.title, area: areaOf(child.kind) })),
    attention,
  };
}
