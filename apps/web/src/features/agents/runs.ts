import {
  AREAS,
  type AgentRun,
  type AgentRunState,
  type AgentRuntimeId,
  type Area,
  type Card,
  type SessionRole,
  type StageDriver,
  type T3Run,
  type TaskAgent,
  type TaskSummary,
} from "@fctry/core";

/** States in which a run no longer has a live runtime. */
const ENDED: Partial<Record<AgentRunState, true>> = { paused: true, stopped: true, failed: true };

/** States whose log grows on its own, so the open run is read again while it is in one. */
const STREAMING: Partial<Record<AgentRunState, true>> = {
  starting: true,
  working: true,
  pausing: true,
};

export type AgentActivity = AgentRunState | "approval" | "question" | "attached" | "detached";

export const ACTIVITY_WORDS: Readonly<Record<AgentActivity, string>> = {
  starting: "Starting",
  working: "Working",
  idle: "Idle",
  approval: "Waiting for approval",
  question: "Waiting for input",
  blocked: "Blocked",
  pausing: "Writing handover",
  paused: "Paused",
  stopped: "Stopped",
  failed: "Failed",
  unknown: "State unknown",
  attached: "Session attached",
  detached: "No agent attached",
};

/** An approval can interrupt startup or a handover, not just a working turn. */
export function runActivity(run: AgentRun): AgentActivity {
  if (!isLive(run)) return run.state;
  if (run.permissions.length > 0 || (run.runtime === "t3" && run.t3?.approval)) return "approval";
  if (run.runtime === "t3" && run.t3?.question && run.state === "blocked") return "question";
  return run.state;
}

/** Only for a task with a run id. The role and runtime alone outlive the run. */
export function liveActivity(agent: TaskAgent | NonNullable<Card["agent"]>): AgentActivity {
  if (agent.run?.approval) return "approval";
  return agent.run?.phase ?? (agent.state === "done" ? "idle" : (agent.state ?? "unknown"));
}

/** A run may already be resuming a paused task. An external session alone proves no turn. */
export function cardActivity(
  card: Card,
  driver: StageDriver | null | undefined,
): AgentActivity | null {
  if (card.status === "done" || card.status === "cancelled") return null;
  if (card.stale) return "detached";
  const agent = card.agent;
  if (agent?.runId !== undefined) return liveActivity(agent);
  if (card.status !== "active") return null;
  if (card.agentAttached || agent?.herdrName != null) {
    if (agent?.run !== undefined) return "attached";
    if (agent?.state !== "done") return agent?.state ?? "attached";
  }
  return driver === "agent" ? "detached" : null;
}

/** The runtime still runs: no end time and not in a state that ends it. */
export function isLive(run: AgentRun): boolean {
  return run.endedAt === null && ENDED[run.state] !== true;
}

/** The run produces output without anyone asking: worth reading again every few seconds. */
export function isStreaming(run: AgentRun): boolean {
  return isLive(run) && STREAMING[run.state] === true;
}

/** A new T3 request can replace another without a change of state or a new log entry. */
export function shouldRefresh(run: AgentRun): boolean {
  return (
    isStreaming(run) ||
    (run.runtime === "t3" && isLive(run) && (run.state === "blocked" || run.state === "unknown"))
  );
}

/** A live run that waits for the human: an approval, or a blocked turn. */
export function needsYou(run: AgentRun): boolean {
  return isLive(run) && (run.state === "blocked" || runActivity(run) === "approval");
}

export type RunGroup = "needs-you" | "working" | "idle" | "unknown" | "recent";

/** The groups of the run list, in the order the page shows them. */
export const RUN_GROUPS: readonly { group: RunGroup; title: string }[] = [
  { group: "needs-you", title: "Needs you" },
  { group: "working", title: "Working" },
  { group: "idle", title: "Idle" },
  { group: "unknown", title: "State unknown" },
  { group: "recent", title: "Recent" },
];

/**
 * A live run whose runtime does not report what it does (herdr): neither working nor idle as far
 * as fctry knows, so it is counted apart from both.
 */
export function groupOf(run: AgentRun): RunGroup {
  if (!isLive(run)) return "recent";
  if (needsYou(run)) return "needs-you";
  if (STREAMING[run.state] === true) return "working";
  if (run.state === "unknown") return "unknown";
  return "idle";
}

/** The runs of each group with the counts of the page's summary. */
export function countRuns(runs: readonly AgentRun[]): {
  /** Live runs whose state fctry knows: working, idle or waiting for you. */
  running: number;
  needsYou: number;
  /** Live runs whose state the runtime does not report. */
  unknown: number;
  ended: number;
} {
  const counts = { running: 0, needsYou: 0, unknown: 0, ended: 0 };
  for (const run of runs) {
    const group = groupOf(run);
    if (group === "recent") counts.ended += 1;
    else if (group === "unknown") counts.unknown += 1;
    else counts.running += 1;
    if (group === "needs-you") counts.needsYou += 1;
  }
  return counts;
}

/** The runs of each group, newest first as `agent.list` returns them; empty groups left out. */
export function groupRuns(
  runs: readonly AgentRun[],
): { group: RunGroup; title: string; runs: AgentRun[] }[] {
  return RUN_GROUPS.map(({ group, title }) => ({
    group,
    title,
    runs: runs.filter((run) => groupOf(run) === group),
  })).filter((entry) => entry.runs.length > 0);
}

/**
 * The run the page opens. A run named in the address is that run or none: null when the list does
 * not hold it, never another run in its place. Without one, the first that needs the human, else
 * the first live one, else the newest; null for an empty list.
 */
export function selectRun(runs: readonly AgentRun[], id: string | undefined): AgentRun | null {
  if (id !== undefined) return runs.find((run) => run.id === id) ?? null;
  return runs.find(needsYou) ?? runs.find(isLive) ?? runs[0] ?? null;
}

const RUNTIME_NAMES: Partial<Record<AgentRuntimeId, string>> = {
  herdr: "herdr",
  acp: "ACP",
  pi: "Pi",
  t3: "T3 Code",
};

/** Recheck the stored display link before allowing navigation outside fctry. */
export function threadHref(thread: T3Run): string | null {
  const { link, threadId } = thread;
  if (!link || /[?#@\\\s]/.test(link)) return null;
  try {
    const url = new URL(link);
    const hosted = url.origin === "https://app.t3.codes";
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!hosted && !(local && /^https?:$/.test(url.protocol))) return null;
    const path = url.pathname.split("/");
    if (hosted && (path.length !== 4 || path[1] !== "threads" || !path[2])) return null;
    return decodeURIComponent(path.at(-1) ?? "") === threadId ? url.href : null;
  } catch {
    return null;
  }
}

export type RuntimeNames = readonly { id: AgentRuntimeId; name: string }[];

export function runtimeName(runtime: AgentRuntimeId, names?: RuntimeNames): string {
  const known = RUNTIME_NAMES[runtime] ?? names?.find((entry) => entry.id === runtime)?.name;
  if (known) return known;
  // Ended runs outlive their plugins. Keep their labels readable after removal.
  const words = runtime.slice("plugin/".length).replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** `Worker`, `Reviewer`: a role as a label. */
export function roleName(role: SessionRole): string {
  return role.charAt(0).toUpperCase() + role.slice(1);
}

/** `Worker on ACP`. */
export function roleLine(run: Pick<AgentRun, "role" | "runtime">, names?: RuntimeNames): string {
  return `${roleName(run.role)} on ${runtimeName(run.runtime, names)}`;
}

/**
 * The runtime shows its agent in a terminal and streams no log to fctry (herdr): what the agent
 * does is read there, not on this page.
 */
export function inTerminal(run: AgentRun): boolean {
  return run.runtime === "herdr" && run.capabilities.terminalAttach && !run.capabilities.streaming;
}

/** What the human can send to a run in its state: nothing, a prompt, or steer and follow-up. */
export type MessageKind = "prompt" | "steer" | "follow-up";

/**
 * A control of the console. `resume` and `continue` name the stage the human saw the task paused
 * in (`pausedStage`), so the daemon refuses them once the task was continued or moved on since;
 * `resume` of a run whose task is not paused names none.
 */
export type RunCommand =
  | { kind: MessageKind; message: string }
  | { kind: "interrupt" | "pause" | "stop" | "detach" | "focus" }
  | { kind: "resume"; pausedStage?: string; steering?: string }
  | { kind: "continue"; pausedStage: string }
  | { kind: "answer"; requestId: string; answers: Record<string, string | string[]> }
  | { kind: "respond"; requestId: string; optionId: string };

/** The controls a run offers in its state with its runtime's capabilities. */
export interface RunControls {
  messages: MessageKind[];
  interrupt: boolean;
  pause: boolean;
  stop: boolean;
  resume: boolean;
  /** `Continue task`: the task paused in a stage no agent works; no runtime starts. */
  continue: boolean;
  focus: boolean;
  respond: boolean;
  answer: boolean;
}

/** What the run's task lets the human do with it beyond stopping and answering it. */
export interface RunAccess {
  /** Prompt, steer, follow-up and pause: the run's role works the active task's current stage. */
  work: boolean;
  /** Resume: the latest conversation of the current role or a failed start since. */
  resume: boolean;
  /** Continue the paused task without an agent: no agent works its stage. */
  continue: boolean;
}

/**
 * A task paused in a stage no agent works (`agentRole` is null): its gate, or a human stage such
 * as the spec approval of a refinement or the triage of a review. `Continue task` continues it
 * without an agent. A task whose process cannot be read (no `stageDriver`) is not offered.
 */
export function pausedWithoutAgent(task: TaskSummary): boolean {
  return task.status === "paused" && task.agentRole == null && task.stageDriver != null;
}

/**
 * What `run` may do for `task`, its row of the active and paused tasks (undefined while the task
 * is neither or not read yet). Only the role the task's stage wants (`agentRole`) works it or
 * resumes; a run of an earlier role keeps only stop, interrupt, its terminal and its approvals.
 */
export function accessOf(
  runs: readonly AgentRun[],
  run: AgentRun,
  task: TaskSummary | undefined,
): RunAccess {
  if (task === undefined) return { work: false, resume: false, continue: false };
  const owns =
    task.id === run.taskId && task.project_id === run.projectId && task.agentRole === run.role;
  const ended = !isLive(run);
  return {
    work:
      owns &&
      task.status === "active" &&
      (run.runtime !== "t3" || (task.agent?.runId === run.id && !task.automation_held)),
    resume:
      owns &&
      ended &&
      task.agentRuntime !== null &&
      task.agent?.runId === undefined &&
      isCurrentConversation(runs, run),
    continue: ended && pausedWithoutAgent(task),
  };
}

/**
 * The controls of `run` with what its task allows (`access`). A prompt goes to an idle run (or one
 * whose state herdr does not report); steer and follow-up to a working one whose runtime takes
 * them; both, and pause, only while the run's role owns the task's stage. Interrupt, stop, the
 * terminal and the answers to pending approvals stay with every live run, of an earlier role too.
 */
export function controlsOf(run: AgentRun, access: RunAccess): RunControls {
  const live = isLive(run);
  const { capabilities: can, state } = run;
  const t3 = run.runtime === "t3";
  const work = live && access.work;
  const canPrompt =
    work &&
    !(
      t3 &&
      (state === "blocked" ||
        state === "unknown" ||
        run.t3?.question !== undefined ||
        run.t3?.approval)
    );
  const messages: MessageKind[] = [];
  if (canPrompt && (state === "idle" || state === "unknown")) messages.push("prompt");
  if (canPrompt && state === "working") {
    if (can.steering) messages.push("steer");
    if (can.followUp) messages.push("follow-up");
  }
  return {
    messages,
    interrupt:
      live &&
      can.interrupt &&
      (state === "starting" || state === "working" || state === "blocked" || state === "unknown"),
    pause: canPrompt && state !== "starting" && state !== "pausing",
    stop: live && can.stop,
    resume: !live && access.resume,
    continue: !live && access.continue,
    focus: live && run.runtime === "herdr" && can.terminalAttach,
    respond: !t3 && live && can.approvals && run.permissions.length > 0,
    answer:
      t3 &&
      work &&
      state === "blocked" &&
      run.t3?.question !== undefined &&
      run.t3.runId !== null &&
      run.permissions.length === 0,
  };
}

/** In newest-first order, a failed launch without a handle does not replace a conversation. */
function isCurrentConversation(runs: readonly AgentRun[], run: AgentRun): boolean {
  for (const entry of runs) {
    if (entry.id === run.id) return true;
    if (entry.taskId !== run.taskId || entry.role !== run.role) continue;
    if (isLive(entry) || entry.attachedAt !== null) return false;
  }
  return false;
}

/** The area whose route shows a task's detail page; a plugin kind lives under Build. */
export function areaOfKind(kind: string | undefined): Area {
  return AREAS.find((area) => area === kind) ?? "build";
}

/**
 * The tasks `Start agent` offers: active or paused, without a run attached, in a stage an agent
 * can start for (`agentRole`), and paused tasks in a stage no agent works, which continue without
 * one. An idle worker from a past stage must not hide a task that still needs a reviewer.
 */
export function startableTasks(tasks: readonly TaskSummary[]): TaskSummary[] {
  return tasks.filter(
    (task) =>
      (task.status === "active" || task.status === "paused") &&
      task.agent?.runId === undefined &&
      (task.agentRole != null || pausedWithoutAgent(task)),
  );
}

const CLOCK = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** The time of a log line: `14:05:09` in the browser's time zone. */
export function clockTime(ts: string): string {
  return CLOCK.format(new Date(ts));
}
