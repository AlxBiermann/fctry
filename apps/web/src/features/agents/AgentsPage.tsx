import type { AgentLog, AgentPermission, AgentRun, TaskSummary } from "@fctry/core";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  type SyntheticEvent,
} from "react";
import {
  ActionMenu,
  Button,
  Field,
  Kv,
  Select,
  Textarea,
  TextButton,
  buttonClassName,
  textButtonClassName,
  type KvItem,
} from "../../components/index.ts";
import { Modal } from "../../lib/Modal.tsx";
import { withProject } from "../../lib/project.ts";
import { AppLink, taskHref } from "../cards/link.tsx";
import { useNow } from "../cards/useNow.ts";
import { ageOf, dateTime } from "../detail/format.ts";
import { SteeringDialog, SteeringPrompt } from "../launch/SteeringPrompt.tsx";
import { usePluginRuntimes } from "../plugin-ui/context.tsx";
import { ActionError, AdminPage, errorMessage } from "../settings/AdminLayout.tsx";
import { AgentMark } from "./AgentMark.tsx";
import { T3Questions } from "./T3Questions.tsx";
import {
  ACTIVITY_WORDS,
  accessOf,
  areaOfKind,
  clockTime,
  controlsOf,
  countRuns,
  groupRuns,
  inTerminal,
  isLive,
  isStreaming,
  needsYou,
  pausedWithoutAgent,
  roleLine,
  roleName,
  runActivity,
  runtimeName,
  startableTasks,
  threadHref,
  type MessageKind,
  type RunCommand,
  type RunControls,
} from "./runs.ts";
import styles from "./AgentsPage.module.css";

export interface AgentsPageProps {
  /** `agent.list` of the selected project, newest first. */
  runs: readonly AgentRun[];
  /**
   * The open run, as fresh as `agent.inspect` has it; null when there is no run or the run the
   * address names is not in `runs`.
   */
  selected: AgentRun | null;
  /** The run the address names when `runs` does not hold it; null otherwise. */
  missing: string | null;
  /** The log of the open run; undefined until `agent.inspect` answers. */
  logs: readonly AgentLog[] | undefined;
  /** Why the log could not be read; null when it could. */
  logsError: string | null;
  /** Active and paused tasks of the selected project; undefined until `task.list` answers. */
  tasks: readonly TaskSummary[] | undefined;
  /** Why the tasks could not be read; null when they could. */
  tasksError: string | null;
  /** `All projects` or the selected project's name, for the empty state. */
  scope: string;
  /** Path of the agent settings, with the project filter. */
  settingsHref: string;
  /** Path that opens the new task dialog, with the project filter. */
  newTaskHref: string;
  onSelect: (runId: string) => void;
  /** Runs one `agent.*` command (or `herdr.focus`) against the run. Rejects with the reason. */
  onCommand: (run: AgentRun, command: RunCommand) => Promise<unknown>;
  /**
   * Starts an agent for an active task, resumes a paused one, and continues one paused in a stage
   * no agent works without an agent; each only while the task is as `task` shows it. Opens the
   * copy field where the role has no runtime. Rejects with the reason.
   */
  onStart: (task: TaskSummary, steering: string) => Promise<unknown>;
}

/**
 * Agents: the runs of the project grouped by what they need, and the console of the open run with
 * its approvals, its log and the controls its runtime supports.
 */
export function AgentsPage({
  runs,
  selected,
  missing,
  logs,
  logsError,
  tasks,
  tasksError,
  scope,
  settingsHref,
  newTaskHref,
  onSelect,
  onCommand,
  onStart,
}: AgentsPageProps) {
  const [starting, setStarting] = useState(false);
  const consoleHeading = useRef<HTMLHeadingElement>(null);
  const task = tasks?.find((entry) => entry.id === selected?.taskId);

  return (
    <AdminPage
      title="Agents"
      summary={summaryOf(runs)}
      actions={
        <Button
          onClick={() => {
            setStarting(true);
          }}
        >
          Start agent
        </Button>
      }
    >
      {runs.length === 0 && missing !== null ? (
        <MissingRun runId={missing} scope={scope} others={false} />
      ) : runs.length === 0 || (selected === null && missing === null) ? (
        <EmptyState scope={scope} settingsHref={settingsHref} newTaskHref={newTaskHref} />
      ) : (
        <div className={styles.split}>
          <RunList runs={runs} selectedId={selected?.id ?? null} onSelect={onSelect} />
          <RunPicker runs={runs} selectedId={selected?.id ?? null} onSelect={onSelect} />
          {selected === null ? (
            <MissingRun runId={missing ?? ""} scope={scope} others />
          ) : (
            <RunConsole
              key={selected.id}
              headingRef={consoleHeading}
              run={selected}
              runs={runs}
              onSelect={onSelect}
              area={areaOfKind(task?.kind)}
              controls={controlsOf(selected, accessOf(runs, selected, task))}
              task={task}
              tasksState={tasksError !== null ? "failed" : tasks !== undefined ? "read" : "reading"}
              logs={logs}
              logsError={logsError}
              onCommand={(command) => onCommand(selected, command)}
            />
          )}
        </div>
      )}
      {starting ? (
        <StartDialog
          tasks={tasks === undefined ? undefined : startableTasks(tasks)}
          runs={runs}
          onSelect={onSelect}
          error={tasksError}
          settingsHref={settingsHref}
          newTaskHref={newTaskHref}
          onStart={onStart}
          onClose={() => {
            setStarting(false);
          }}
        />
      ) : null}
    </AdminPage>
  );
}

/**
 * `2 running, 1 needs you, 1 state unknown, 3 ended.` A run whose runtime does not report its
 * state is counted apart: fctry cannot say it runs or idles.
 */
function summaryOf(runs: readonly AgentRun[]): string {
  if (runs.length === 0) return "No runs yet.";
  const counts = countRuns(runs);
  const parts = [`${String(counts.running)} running`];
  if (counts.needsYou > 0) {
    parts.push(`${String(counts.needsYou)} ${counts.needsYou === 1 ? "needs" : "need"} you`);
  }
  if (counts.unknown > 0) parts.push(`${String(counts.unknown)} state unknown`);
  parts.push(`${String(counts.ended)} ended`);
  return `${parts.join(", ")}.`;
}

function EmptyState({
  scope,
  settingsHref,
  newTaskHref,
}: {
  scope: string;
  settingsHref: string;
  newTaskHref: string;
}) {
  const headingId = useId();
  return (
    <section className={styles.empty} aria-labelledby={headingId}>
      <h2 id={headingId} className="t-object">
        No agent has run in {scope} yet.
      </h2>
      <p className={styles.emptyText}>
        Start one here for an active task, or from a card on a board. Each run shows up here with
        its log, its approvals and the controls to steer, pause or stop it. No task to work on yet?{" "}
        <AppLink href={newTaskHref}>Create a task</AppLink>.
      </p>
      <p className={styles.emptyText}>
        Which runtime runs a worker or a reviewer is chosen in the{" "}
        <AppLink href={settingsHref}>agent settings</AppLink>. Without a managed runtime fctry gives
        you the prompt to copy instead.
      </p>
    </section>
  );
}

/**
 * The run the address names is not among the runs of the page: it ran in another project than the
 * one chosen, or no longer exists. No other run stands in for it; the human picks one.
 */
function MissingRun({ runId, scope, others }: { runId: string; scope: string; others: boolean }) {
  const headingId = useId();
  return (
    <section className={styles.empty} aria-labelledby={headingId}>
      <h2 id={headingId} className="t-object">
        This run is not available.
      </h2>
      <p className={styles.emptyText}>
        The address names a run that does not belong to {scope}. It may have run in another project,
        or it no longer exists.{" "}
        {others
          ? "Pick a run from the list to open it."
          : "Choose its project in the sidebar to look for it there."}
      </p>
      <p className="t-meta">
        Run id <span className="mono">{runId}</span>
      </p>
    </section>
  );
}

/** A stage hint or CLI flag is a request, never a runtime observation. */
function ModelInfo({ run, compact = false }: { run: AgentRun; compact?: boolean }) {
  const model = run.model ?? run.launch?.model;
  const effort = run.effort ?? run.launch?.effort;
  if (compact && !model && !effort) return null;
  return (
    <span className={styles.modelInfo}>
      {!compact || model ? (
        <span>
          {compact ? null : "Model "}
          <strong>{model ?? "Not reported"}</strong>
          {model && !run.model ? " (configured)" : null}
        </span>
      ) : null}
      {!compact || effort ? (
        <span>
          Effort <strong>{effort ?? "Not reported"}</strong>
          {effort && !run.effort ? " (configured)" : null}
        </span>
      ) : null}
    </span>
  );
}

/** The run list beside the console on a wide screen. */
function RunList({
  runs,
  selectedId,
  onSelect,
}: {
  runs: readonly AgentRun[];
  /** The open run; null while none is (the address names a run that is not listed). */
  selectedId: string | null;
  onSelect: (runId: string) => void;
}) {
  const now = useNow();
  const runtimes = usePluginRuntimes();
  return (
    <section className={styles.roster} aria-label="Agent runs">
      {groupRuns(runs).map(({ group, title, runs: members }) => (
        <section key={group} className={styles.group} aria-labelledby={`runs-${group}`}>
          <h2
            id={`runs-${group}`}
            className={styles.groupTitle}
            data-tone={group === "needs-you" ? "hold" : undefined}
          >
            {title} <span className={styles.groupCount}>{members.length}</span>
          </h2>
          <ul role="list" className={styles.runs}>
            {members.map((run) => (
              <li key={run.id}>
                <button
                  type="button"
                  className={styles.run}
                  aria-current={run.id === selectedId ? "true" : undefined}
                  onClick={() => {
                    onSelect(run.id);
                  }}
                >
                  <span className={styles.runHead}>
                    <AgentMark activity={runActivity(run)} />
                    <span className="mono">{run.taskId}</span>
                    <span className={styles.runTitle}>{run.title}</span>
                  </span>
                  <span className={styles.runMeta}>
                    <span className={styles.runState}>{ACTIVITY_WORDS[runActivity(run)]}</span>
                    <span>{roleLine(run, runtimes)}</span>
                    <ModelInfo run={run} compact />
                    <span>
                      {run.endedAt === null
                        ? `started ${ageOf(run.startedAt, now)} ago`
                        : `ended ${ageOf(run.endedAt, now)} ago`}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}

/**
 * The run list on a narrow screen: one picker grouped as the list is, so the console follows right
 * under it, and the other runs that need you as direct links, so a waiting approval is not hidden
 * in the picker.
 */
function RunPicker({
  runs,
  selectedId,
  onSelect,
}: {
  runs: readonly AgentRun[];
  selectedId: string | null;
  onSelect: (runId: string) => void;
}) {
  const waiting = runs.filter((run) => needsYou(run) && run.id !== selectedId);
  const waitingId = useId();
  return (
    <section className={styles.picker} aria-label="Pick a run">
      <Field label="Run">
        {(control) => (
          <Select
            {...control}
            value={selectedId ?? ""}
            onChange={(event) => {
              onSelect(event.currentTarget.value);
            }}
          >
            {selectedId === null ? (
              <option value="" disabled>
                Pick a run
              </option>
            ) : null}
            {groupRuns(runs).map(({ group, title, runs: members }) => (
              <optgroup key={group} label={`${title} (${String(members.length)})`}>
                {members.map((run) => (
                  <option key={run.id} value={run.id}>
                    {run.taskId} {run.title}, {ACTIVITY_WORDS[runActivity(run)].toLowerCase()}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
        )}
      </Field>
      {waiting.length === 0 ? null : (
        <div className={styles.pickerHold} role="group" aria-labelledby={waitingId}>
          <p id={waitingId} className={styles.pickerHoldTitle}>
            {waiting.length === 1
              ? "Another run needs you"
              : `${String(waiting.length)} other runs need you`}
          </p>
          <ul role="list" className={styles.pickerHoldRuns}>
            {waiting.map((run) => (
              <li key={run.id}>
                <TextButton
                  onClick={() => {
                    onSelect(run.id);
                  }}
                >
                  <span className="mono">{run.taskId}</span>&nbsp;{run.title}
                </TextButton>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** Words of a control's success, said in the status line after the daemon answered. */
const DONE: Readonly<Record<RunCommand["kind"], string>> = {
  prompt: "Prompt sent.",
  steer: "Steering sent.",
  "follow-up": "Follow-up queued.",
  interrupt: "Turn interrupted.",
  pause: "Pause requested. The agent writes its handover, then the task pauses.",
  stop: "Agent stopped. The task keeps its stage.",
  detach: "Detached locally. Check the original thread in T3 Code.",
  resume: "Agent resumed.",
  continue: "Task continued.",
  focus: "Terminal shown in herdr.",
  respond: "Answer sent.",
  answer: "Reply sent to T3 Code.",
};

/** Whether the active and paused tasks, which decide the controls, are read. */
type TasksState = "reading" | "read" | "failed";

/** Where a command was given, so its answer shows beside it. */
type Origin = "controls" | "approvals" | "composer" | "stop";

interface Feedback {
  origin: Origin;
  /** T3 may replace the request before the previous submission returns. */
  requestId?: string;
  /** The success sentence, or the daemon's reason for a refusal. */
  text: string;
  failed: boolean;
}

/** A runtime can ask for approval before it acknowledges the launch or resume. */
function launchApproval(runs: readonly AgentRun[], taskId: string, role: TaskSummary["agentRole"]) {
  return runs.find(
    (entry) =>
      entry.taskId === taskId &&
      entry.role === role &&
      isLive(entry) &&
      (entry.permissions.length > 0 || (entry.runtime === "t3" && needsYou(entry))),
  );
}

function RunConsole({
  headingRef,
  run,
  runs,
  onSelect,
  area,
  controls,
  task,
  tasksState,
  logs,
  logsError,
  onCommand,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  run: AgentRun;
  runs: readonly AgentRun[];
  onSelect: AgentsPageProps["onSelect"];
  area: string;
  controls: RunControls;
  /** The run's task among the active and paused ones; undefined when it is neither or unread. */
  task: TaskSummary | undefined;
  tasksState: TasksState;
  logs: readonly AgentLog[] | undefined;
  logsError: string | null;
  onCommand: (command: RunCommand) => Promise<unknown>;
}) {
  const [pending, setPending] = useState<RunCommand["kind"] | null>(null);
  const runtimes = usePluginRuntimes(run.projectId);
  const [answering, setAnswering] = useState(false);
  const busy = pending !== null || answering;
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [stopping, setStopping] = useState<"stop" | "detach" | null>(null);
  const [resuming, setResuming] = useState<Extract<RunCommand, { kind: "resume" }> | null>(null);
  // The draft lives with the run's console, so it outlasts a composer that closes while the agent
  // works and comes back when it is idle again.
  const [draft, setDraft] = useState("");
  const headingId = useId();

  useEffect(() => {
    if (pending !== "resume") return;
    const approval = launchApproval(runs, run.taskId, run.role);
    if (approval) onSelect(approval.id);
  }, [pending, runs, run.taskId, run.role, onSelect]);

  /** A prompt may be awaiting a permission answer. Don't lock that answer behind the prompt. */
  async function execute(command: RunCommand, origin: Origin): Promise<boolean> {
    const replying = command.kind === "respond" || command.kind === "answer";
    const request = command.kind === "answer" ? { requestId: command.requestId } : {};
    if (replying) setAnswering(true);
    else setPending(command.kind);
    setFeedback(null);
    try {
      await onCommand(command);
      setFeedback({ origin, text: DONE[command.kind], failed: false, ...request });
      return true;
    } catch (error) {
      setFeedback({ origin, text: errorMessage(error), failed: true, ...request });
      return false;
    } finally {
      if (replying) setAnswering(false);
      else setPending(null);
    }
  }

  function stop() {
    if (!stopping || !confirmingStop) return;
    void execute({ kind: stopping }, "stop").then((done) => {
      if (!done) return;
      setStopping(null);
      // The Stop agent button that opened the dialog is gone with the live run: keep the reader
      // in the console instead of on the body.
      requestAnimationFrame(() => {
        headingRef.current?.focus();
      });
    });
  }

  const live = isLive(run);
  // A message typed for a run that ended stays readable instead of vanishing with the composer.
  const stranded = !live && draft.trim() !== "";
  const composing = controls.messages.length > 0 || stranded;
  const thread = run.runtime === "t3" ? run.t3 : null;
  const href = thread ? threadHref(thread) : null;
  const request = controls.answer ? thread?.question : undefined;
  const reviewInT3 = run.runtime === "t3" && runActivity(run) === "approval";
  const approving = run.runtime !== "t3" && run.permissions.length > 0 && live;
  const canDetach = controls.stop && run.state === "unknown" && !!thread;
  const confirmingStop = stopping === "detach" ? canDetach : stopping === "stop" && controls.stop;
  // A runtime that shows its agent in a terminal and wrote no log here: the terminal is the place.
  const terminalOnly = inTerminal(run) && logs?.length === 0;
  const focusInControls = controls.focus && !terminalOnly;

  /** Where the latest answer shows: beside the control that asked, while that is on screen. */
  const at: Origin | null =
    feedback === null ||
    (feedback.requestId !== undefined &&
      request !== undefined &&
      feedback.requestId !== request.requestId)
      ? null
      : feedback.origin === "composer" && !composing
        ? "controls"
        : feedback.origin === "approvals" && !approving
          ? "controls"
          : feedback.origin === "stop" && !confirmingStop
            ? "controls"
            : feedback.origin;
  const failureAt = (origin: Origin) =>
    feedback !== null && feedback.failed && at === origin ? feedback.text : null;
  // Success is said in a live region that stays mounted: the composer's while it is open.
  const composerStatus =
    feedback !== null && !feedback.failed && at === "composer" ? feedback.text : "";
  const consoleStatus =
    feedback !== null && !feedback.failed && at !== null && at !== "composer" ? feedback.text : "";

  const hasActions =
    href !== null ||
    controls.interrupt ||
    controls.pause ||
    focusInControls ||
    controls.resume ||
    controls.continue ||
    controls.stop;

  function showTerminal() {
    void execute({ kind: "focus" }, "controls");
  }

  return (
    <section className={styles.console} aria-labelledby={headingId}>
      <header className={styles.consoleTop}>
        <div className={styles.consoleHead}>
          <h2 id={headingId} ref={headingRef} tabIndex={-1} className={styles.consoleTitle}>
            <AppLink href={taskHref(area, run.taskId)} className={styles.taskLink}>
              <span className="mono">{run.taskId}</span> {run.title}
            </AppLink>
          </h2>
          <p className={styles.consoleState}>
            <AgentMark activity={runActivity(run)} />
            <span>{ACTIVITY_WORDS[runActivity(run)]}</span>
            <span className={styles.quiet}>{roleLine(run, runtimes)}</span>
            {task ? (
              <span className={styles.quiet}>Task: {task.stageTitle ?? task.stage}</span>
            ) : null}
          </p>
          <ModelInfo run={run} />
        </div>

        {hasActions ? (
          <div className={styles.controls} role="group" aria-label="Run controls">
            {href ? (
              <a className={textButtonClassName} href={href} target="_blank" rel="noreferrer">
                Open in T3 Code
              </a>
            ) : null}
            {controls.interrupt ? (
              <TextButton
                disabled={busy}
                onClick={() => void execute({ kind: "interrupt" }, "controls")}
              >
                Interrupt turn
              </TextButton>
            ) : null}
            {focusInControls ? (
              <TextButton disabled={busy} onClick={showTerminal}>
                Show terminal
              </TextButton>
            ) : null}
            {controls.resume ? (
              <TextButton
                disabled={busy}
                onClick={() => {
                  setResuming(
                    task?.status === "paused"
                      ? { kind: "resume", pausedStage: task.stage }
                      : { kind: "resume" },
                  );
                }}
              >
                Resume agent
              </TextButton>
            ) : null}
            {controls.continue && task !== undefined ? (
              <TextButton
                disabled={busy}
                onClick={() =>
                  void execute({ kind: "continue", pausedStage: task.stage }, "controls")
                }
              >
                Continue task
              </TextButton>
            ) : null}
            {controls.pause || controls.stop ? (
              <ActionMenu label="More agent actions" disabled={busy}>
                {controls.pause ? (
                  <button type="button" onClick={() => void execute({ kind: "pause" }, "controls")}>
                    Pause with handover
                  </button>
                ) : null}
                {controls.stop ? (
                  <button
                    type="button"
                    data-danger
                    onClick={() => {
                      setFeedback(null);
                      setStopping("stop");
                    }}
                  >
                    Stop agent
                  </button>
                ) : null}
                {canDetach ? (
                  <button
                    type="button"
                    data-danger
                    onClick={() => {
                      setFeedback(null);
                      setStopping("detach");
                    }}
                  >
                    Detach locally
                  </button>
                ) : null}
              </ActionMenu>
            ) : null}
          </div>
        ) : null}
      </header>
      {run.error === null ? null : (
        <p className={styles.runError} role="alert">
          {run.error}
        </p>
      )}
      <p className={styles.status} role="status">
        {consoleStatus}
      </p>
      <ActionError message={failureAt("controls")} />

      {reviewInT3 ? (
        <p className={styles.approval}>Review this permission request in T3 Code.</p>
      ) : null}
      {request ? (
        <T3Questions
          key={JSON.stringify([thread?.threadId, thread?.runId, request])}
          request={request}
          sending={answering}
          stale={logsError !== null || tasksState === "failed"}
          disabled={
            pending === "stop" ||
            pending === "interrupt" ||
            (feedback?.requestId === request.requestId && !feedback.failed)
          }
          onAnswer={(answers) =>
            void execute({ kind: "answer", requestId: request.requestId, answers }, "controls")
          }
        />
      ) : null}

      {approving ? (
        <Approvals
          permissions={run.permissions}
          enabled={controls.respond && !answering}
          supported={run.capabilities.approvals}
          failure={failureAt("approvals")}
          onRespond={(requestId, optionId) =>
            void execute({ kind: "respond", requestId, optionId }, "approvals")
          }
        />
      ) : null}

      {terminalOnly ? (
        <TerminalNote run={run} onShow={controls.focus ? showTerminal : null} busy={busy} />
      ) : (
        <LogTape run={run} logs={logs} error={logsError} />
      )}

      {controls.messages.length > 0 || request || reviewInT3 ? null : !isLive(run) &&
        task?.agentRole === run.role &&
        task.agentRuntime === null &&
        task.agent?.runId === undefined ? (
        <p className={styles.note}>
          To resume this {run.role}, choose a runtime in{" "}
          <AppLink href={withProject("/settings/agents", run.projectId)}>agent settings</AppLink>.
          You can also copy the prompt from the task.
        </p>
      ) : (
        <p className={styles.note}>{silentReason(run, controls, task, tasksState)}</p>
      )}
      {composing ? (
        <Composer
          kinds={controls.messages}
          busy={busy}
          message={draft}
          onMessage={setDraft}
          status={composerStatus}
          failure={failureAt("composer")}
          onSend={(kind, message) => execute({ kind, message }, "composer")}
        />
      ) : null}

      <Facts run={run} />

      {resuming && controls.resume ? (
        <SteeringDialog
          taskId={run.taskId}
          title={run.title}
          {...(task?.agentRuntime
            ? {
                target: {
                  projectId: run.projectId,
                  role: run.role,
                  runtime: task.agentRuntime,
                  destination: roleLine({ role: run.role, runtime: task.agentRuntime }, runtimes),
                },
              }
            : {})}
          resume
          onClose={() => {
            setResuming(null);
          }}
          onSubmit={(steering) => {
            void execute(steering ? { ...resuming, steering } : resuming, "controls");
          }}
        />
      ) : null}
      {confirmingStop ? (
        <Modal
          title={
            stopping === "detach"
              ? `Detach ${run.taskId} locally?`
              : `Stop the agent of ${run.taskId}?`
          }
          sentence={
            stopping === "detach"
              ? "fctry will stop tracking this run. The agent may still be working in T3 Code. Check the original thread before starting another agent in this workspace."
              : "The runtime ends now, mid-turn if it is working. The task keeps its stage, worktree and branch. Resume it here or from its card."
          }
          cancelFirst
          onClose={() => {
            setStopping(null);
          }}
          buttons={
            // Only a click or a key on this very button stops: the form has no submit button, so
            // `Enter` in the dialog never confirms. While a command runs it stays focusable but
            // does nothing, so the focus does not drop out of the dialog.
            <Button
              className={styles.danger}
              aria-disabled={busy ? true : undefined}
              onClick={() => {
                if (!busy) stop();
              }}
            >
              {stopping === "detach" ? "Detach locally" : "Stop agent"}
            </Button>
          }
        >
          {pending === "stop" ? <p className="t-meta">Stopping the agent.</p> : null}
          {pending === "detach" ? <p className="t-meta">Detaching locally.</p> : null}
          <ActionError message={failureAt("stop")} />
        </Modal>
      ) : null}
    </section>
  );
}

/**
 * Why a run takes no message now, and what does. Only the role the task's active stage wants takes
 * messages; a run of an earlier role keeps its stop, interrupt, terminal and answers.
 */
function silentReason(
  run: AgentRun,
  controls: RunControls,
  task: TaskSummary | undefined,
  tasksState: TasksState,
): string {
  if (!isLive(run)) {
    if (controls.continue) {
      return "The task is paused in a stage no agent works. Continue the task to let that stage go on; no agent starts.";
    }
    if (!controls.resume) return "This run has ended. Open the task to see its current stage.";
    return run.state === "paused"
      ? "The task is paused with a handover. Resume the agent to go on."
      : "This run has ended. Resume the agent to continue the task.";
  }
  if (run.runtime === "t3" && run.state === "unknown")
    return "Checking the thread in T3 Code. If it stays offline, check the connection in Settings → Agents or detach locally under More agent actions.";
  if (run.runtime !== "t3" && run.state === "blocked")
    return run.permissions.length > 0
      ? "The agent waits for your answer above."
      : "The agent needs input. Check its terminal or log.";
  if (run.state === "pausing")
    return "The agent is writing its handover; the task pauses after it.";
  if (tasksState === "reading") return "Reading the task’s stage before offering prompts.";
  if (tasksState === "failed") {
    return "The task could not be read, so prompts stay closed. Stop or interrupt the agent here if needed.";
  }
  if (task === undefined) {
    return "The task is neither active nor paused, so this run takes no messages. Open the task to see why.";
  }
  if (task.status === "paused") {
    return "The task is paused, so this run takes no messages. Continue the task to go on.";
  }
  if (task.agentRole !== run.role) {
    return `The task’s stage no longer belongs to the ${run.role}. Stop this run, or open the task to see its stage.`;
  }
  if (run.runtime === "t3" && task.agent?.runId !== run.id)
    return "This run no longer owns the task. Open the task to find its current agent.";
  if (run.runtime === "t3" && task.automation_held)
    return "Automation is on hold. Open the task to continue.";
  if (run.runtime === "t3" && run.state === "blocked")
    return "Check the thread in T3 Code to see what the agent needs.";
  if (run.state === "working") {
    return "The agent is working. Its runtime takes no message mid-turn; interrupt the turn to prompt it.";
  }
  return "The agent is starting. Prompts open once it is idle.";
}

function Approvals({
  permissions,
  enabled,
  supported,
  failure,
  onRespond,
}: {
  permissions: readonly AgentPermission[];
  enabled: boolean;
  supported: boolean;
  /** Why the last answer was refused. */
  failure: string | null;
  onRespond: (requestId: string, optionId: string) => void;
}) {
  return (
    <div className={styles.approvals}>
      {permissions.map((permission) => (
        <ApprovalRequest
          key={permission.requestId}
          permission={permission}
          enabled={enabled}
          onRespond={onRespond}
        />
      ))}
      {supported ? null : (
        <p className="t-meta">This runtime takes no answers from here. Answer in its terminal.</p>
      )}
      <ActionError message={failure} />
    </div>
  );
}

type PermissionOption = AgentPermission["options"][number];

/**
 * The options of a request as the agent offers them, sorted by reach. `allow_once` is the one answer
 * filled as primary; every other answer for this request alone stays plain, whatever its name says
 * (Pi's `Yes`/`No`, its choices, kinds fctry does not know). Kinds ending in `_always` may outlast
 * the request; they stand apart. Nothing is answered or narrowed for the human.
 */
function sortOptions(options: readonly PermissionOption[]): {
  primary: PermissionOption | undefined;
  once: PermissionOption[];
  lasting: PermissionOption[];
} {
  const lasting = options.filter((option) => option.kind.endsWith("_always"));
  const single = options.filter((option) => !option.kind.endsWith("_always"));
  const primary = single.find((option) => option.kind === "allow_once");
  return { primary, once: single.filter((option) => option !== primary), lasting };
}

function ApprovalRequest({
  permission,
  enabled,
  onRespond,
}: {
  permission: AgentPermission;
  enabled: boolean;
  onRespond: (requestId: string, optionId: string) => void;
}) {
  const titleId = useId();
  const lastingId = useId();
  const { primary, once, lasting } = sortOptions(permission.options);
  const answer = (option: PermissionOption) => () => {
    onRespond(permission.requestId, option.id);
  };
  return (
    <div className={styles.approval} role="group" aria-labelledby={titleId}>
      <p className={styles.approvalLead}>The agent asks for approval</p>
      <p id={titleId} className={styles.approvalTitle}>
        {permission.title}
      </p>
      {primary === undefined && once.length === 0 ? null : (
        <div className={styles.options}>
          {primary === undefined ? null : (
            <Button disabled={!enabled} data-kind={primary.kind} onClick={answer(primary)}>
              {primary.name}
            </Button>
          )}
          {once.map((option) => (
            <TextButton
              key={option.id}
              disabled={!enabled}
              data-kind={option.kind}
              onClick={answer(option)}
            >
              {option.name}
            </TextButton>
          ))}
        </div>
      )}
      {lasting.length === 0 ? null : (
        <div className={styles.lasting} role="group" aria-label="Lasting answers">
          <p id={lastingId} className={styles.lastingNote}>
            These answers may also cover later requests. The agent’s runtime decides how far they
            reach; fctry does not limit them.
          </p>
          <div className={styles.options}>
            {lasting.map((option) => (
              <TextButton
                key={option.id}
                disabled={!enabled}
                data-kind={option.kind}
                aria-describedby={lastingId}
                onClick={answer(option)}
              >
                {option.name}
              </TextButton>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * In place of an empty log, for a runtime that shows its agent in a terminal and streams nothing
 * here: where the output is, and the way there while the run lives.
 */
function TerminalNote({
  run,
  onShow,
  busy,
}: {
  run: AgentRun;
  /** Shows the terminal; null once the run ended or its runtime cannot. */
  onShow: (() => void) | null;
  busy: boolean;
}) {
  const headingId = useId();
  const runtime = runtimeName(run.runtime);
  const live = isLive(run);
  return (
    <section className={styles.terminal} aria-labelledby={headingId}>
      <h3 id={headingId} className={styles.terminalTitle}>
        {live
          ? `This agent works in a ${runtime} terminal`
          : `This run worked in a ${runtime} terminal`}
      </h3>
      <p className={styles.terminalText}>
        {live
          ? `${runtime} sends no log to fctry. The agent’s output and any question it asks are in its terminal.`
          : `${runtime} sent no log to fctry; the output stayed in its terminal.`}
      </p>
      {onShow === null ? null : (
        <div>
          <Button disabled={busy} onClick={onShow}>
            Show terminal
          </Button>
        </div>
      )}
    </section>
  );
}

/**
 * The log of a run on the machine ground. It follows new lines while the reader is at its end and
 * stays put once they scroll up to read.
 */
function LogTape({
  run,
  logs,
  error,
}: {
  run: AgentRun;
  logs: readonly AgentLog[] | undefined;
  error: string | null;
}) {
  const body = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const count = logs?.length ?? 0;

  useLayoutEffect(() => {
    const element = body.current;
    if (element !== null && pinned.current) element.scrollTop = element.scrollHeight;
  }, [logs]);

  const label = `Log of ${run.taskId}`;
  return (
    <figure className={styles.tape}>
      <figcaption className={styles.tapeBar}>
        <span className={styles.tapeName}>{run.harness}</span>
        <span className={styles.tapeBadge}>
          {isStreaming(run) ? "live" : `${String(count)} ${count === 1 ? "line" : "lines"}`}
        </span>
      </figcaption>
      <div
        ref={body}
        className={styles.tapeBody}
        role="log"
        aria-label={label}
        tabIndex={0}
        onScroll={(event) => {
          const element = event.currentTarget;
          pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
        }}
      >
        {logs === undefined ? (
          error === null ? (
            <p className={styles.tapeNote}>Reading the log.</p>
          ) : null
        ) : logs.length === 0 ? (
          <p className={styles.tapeNote}>
            {isLive(run) ? "No output yet." : "This run wrote no output."}
          </p>
        ) : (
          logs.map((line, index) => (
            <div key={`${line.at}-${String(index)}`} className={styles.line} data-kind={line.kind}>
              <time className={styles.lineTime} dateTime={line.at}>
                {clockTime(line.at)}
              </time>
              <span className={styles.lineKind}>{line.kind}</span>
              <span className={styles.lineText}>{line.text}</span>
            </div>
          ))
        )}
        {isStreaming(run) ? <span className={styles.cursor} aria-hidden="true" /> : null}
      </div>
      {error === null ? null : (
        <p className={styles.tapeError} role="alert">
          {error}
        </p>
      )}
    </figure>
  );
}

const SEND_BUTTON: Readonly<Record<MessageKind, string>> = {
  prompt: "Send prompt",
  steer: "Steer",
  "follow-up": "Queue follow-up",
};

/** What the composer's buttons do, said once, and how the keyboard sends. */
function composerHint(kinds: readonly MessageKind[]): string {
  const steer = kinds.includes("steer");
  const followUp = kinds.includes("follow-up");
  const what =
    steer && followUp
      ? "Steer reaches the agent before its next step; a follow-up waits until this turn ends."
      : steer
        ? "Steer reaches the agent before its next step in this turn."
        : followUp
          ? "A follow-up waits until this turn ends."
          : "The prompt starts the agent’s next turn.";
  const primary = kinds[0] ?? "prompt";
  return `${what} Ctrl+Enter or ⌘+Enter: ${SEND_BUTTON[primary]}.`;
}

/**
 * The message box of the console. With no kind to send (`kinds` empty) the run ended under an
 * unsent draft: the draft stays to copy, and can be discarded.
 */
function Composer({
  kinds,
  busy,
  message,
  onMessage,
  status,
  failure,
  onSend,
}: {
  kinds: readonly MessageKind[];
  busy: boolean;
  /** The draft, kept by the console. */
  message: string;
  onMessage: Dispatch<SetStateAction<string>>;
  /** The answer to the last message sent from here. */
  status: string;
  /** Why the last message sent from here was refused. */
  failure: string | null;
  onSend: (kind: MessageKind, message: string) => Promise<boolean>;
}) {
  const [primary, ...rest] = kinds;
  const text = message.trim();
  const ended = primary === undefined;

  function send(kind: MessageKind | undefined) {
    if (kind === undefined || text === "" || busy) return;
    const sending = message;
    void onSend(kind, text).then((sent) => {
      // Only the text that went out is cleared: what the human typed while it was sent stays, and
      // a failed send keeps the whole draft beside its error.
      if (sent) onMessage((current) => (current === sending ? "" : current));
    });
  }

  return (
    <form
      className={styles.composer}
      noValidate
      onSubmit={(event: SyntheticEvent<HTMLFormElement>) => {
        event.preventDefault();
        send(primary);
      }}
    >
      <Field
        label={ended ? "Unsent message" : "Message to the agent"}
        hint={
          ended
            ? "The run ended before this message was sent. Copy it if you still need it."
            : composerHint(kinds)
        }
      >
        {(control) => (
          <Textarea
            {...control}
            className={styles.message}
            rows={3}
            readOnly={ended}
            value={message}
            onChange={(event) => {
              onMessage(event.currentTarget.value);
            }}
            onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                send(primary);
              }
            }}
          />
        )}
      </Field>
      <div className={styles.composerActions}>
        {ended ? (
          <TextButton
            onClick={() => {
              onMessage("");
            }}
          >
            Discard message
          </TextButton>
        ) : (
          <>
            <Button type="submit" disabled={busy || text === ""}>
              {SEND_BUTTON[primary]}
            </Button>
            {rest.map((kind) => (
              <TextButton
                key={kind}
                disabled={busy || text === ""}
                onClick={() => {
                  send(kind);
                }}
              >
                {SEND_BUTTON[kind]}
              </TextButton>
            ))}
          </>
        )}
        <p className={styles.status} role="status">
          {status}
        </p>
      </div>
      {/* A refusal of a run that ended since is said by the hint above, not in the daemon's words. */}
      {ended ? null : <ActionError message={failure} />}
    </form>
  );
}

function Facts({ run }: { run: AgentRun }) {
  const items: { key: string; value: ReactNode; machine?: boolean }[] = [
    { key: "project", value: run.projectId, machine: true },
    ...(run.launch ? [{ key: "launch stage", value: run.launch.stage }] : []),
    { key: "harness", value: run.harness, machine: true },
    { key: "directory", value: run.cwd, machine: true },
    { key: "started", value: dateTime(run.startedAt) },
  ];
  if (run.attachedAt !== null) items.push({ key: "attached", value: dateTime(run.attachedAt) });
  items.push(
    run.endedAt === null
      ? { key: "last seen", value: dateTime(run.lastSeenAt) }
      : { key: "ended", value: dateTime(run.endedAt) },
  );
  if (run.externalSessionId !== null) {
    items.push({ key: "runtime session", value: run.externalSessionId, machine: true });
  }
  if (run.factorySessionId !== null) {
    items.push({ key: "fctry session", value: run.factorySessionId, machine: true });
  }
  return (
    <div className={styles.facts}>
      <Kv items={items} />
    </div>
  );
}

/** The sentence of the start dialog while the tasks load, failed to load, or are none. */
function startSentence(tasks: readonly TaskSummary[] | undefined, error: string | null): string {
  if (tasks === undefined)
    return error === null ? "Reading the tasks." : "The tasks could not be read.";
  if (tasks.length === 0) {
    return "No active or paused task here waits for an agent. Create a task, or pick another project in the sidebar.";
  }
  return "The task’s stage determines whether a worker or reviewer starts. Paused tasks resume from their handover.";
}

/**
 * The button of the start dialog for `task`: `Start agent` for new work, `Resume agent` for a task
 * paused with an agent's handover, `Continue task` for one paused in a stage no agent works.
 */
function startVerb(task: TaskSummary | undefined): string {
  if (task?.status !== "paused") return "Start agent";
  return pausedWithoutAgent(task) ? "Continue task" : "Resume agent";
}

/**
 * What `Start agent` does for the chosen task: its stage, the role that starts and the runtime that
 * runs it, as the settings resolve them. A role without a runtime gets the prompt to copy.
 */
function StartPlan({ task, settingsHref }: { task: TaskSummary; settingsHref: string }) {
  const runtimes = usePluginRuntimes(task.project_id);
  // The stage as the process names it, else its id.
  const stage = task.stageTitle ?? task.stage;
  if (pausedWithoutAgent(task)) {
    return (
      <>
        <Kv items={[{ key: "stage", value: stage }]} />
        <p className="t-meta">
          {task.id} is paused at {stage}. Continue this stage without starting an agent.
        </p>
      </>
    );
  }
  const role = task.agentRole;
  const items: KvItem[] = [{ key: "stage", value: stage }];
  if (role != null) items.push({ key: "role", value: roleName(role) });
  if (task.agentRuntime === null) items.push({ key: "runtime", value: "Manual start" });
  else if (task.agentRuntime !== undefined) {
    items.push({
      key: "runtime",
      value: runtimeName(task.agentRuntime, runtimes),
    });
  }
  return (
    <>
      <Kv items={items} />
      {role != null && task.agentRuntime === null ? (
        <p className="t-meta">
          No runtime is enabled for the {role}. Copy the prompt and working directory to use in your
          own agent, or choose a runtime in the{" "}
          <AppLink href={settingsHref}>agent settings</AppLink> to start one from here.
        </p>
      ) : task.status === "paused" && role != null ? (
        <p className="t-meta">The {role} picks up from the handover of its last run.</p>
      ) : null}
    </>
  );
}

function StartDialog({
  tasks,
  runs,
  error,
  settingsHref,
  newTaskHref,
  onSelect,
  onStart,
  onClose,
}: {
  tasks: readonly TaskSummary[] | undefined;
  runs: readonly AgentRun[];
  error: string | null;
  settingsHref: string;
  newTaskHref: string;
  onSelect: AgentsPageProps["onSelect"];
  onStart: AgentsPageProps["onStart"];
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [steering, setSteering] = useState("");
  const [submission, setSubmission] = useState<TaskSummary | "done" | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const list = tasks ?? [];
  // The first task is chosen once, when the tasks first arrive. From then on the choice stays put
  // however the list changes: a task that left it is not replaced by another, the human picks again.
  const first = list[0];
  if (chosen === null && first !== undefined) setChosen(first.id);
  const task = list.find((entry) => entry.id === chosen);
  const gone = chosen !== null && task === undefined;
  const verb = startVerb(task);

  // The chosen task leaves the picker as soon as its run appears. Follow that run's approval
  // before the RPC resolves; a late result must not close a subsequently opened dialog.
  useEffect(() => {
    if (submission === null) return;
    if (submission === "done") {
      onClose();
      return;
    }
    const approval = launchApproval(runs, submission.id, submission.agentRole);
    if (approval) {
      onClose();
      onSelect(approval.id);
    }
  }, [submission, runs, onClose, onSelect]);

  function submit() {
    if (task === undefined || submission !== null) return;
    setSubmission(task);
    setFailure(null);
    onStart(task, pausedWithoutAgent(task) ? "" : steering.trim())
      .then(() => {
        setSubmission("done");
      })
      .catch((error: unknown) => {
        setSubmission(null);
        setFailure(errorMessage(error));
      });
  }

  if (submission === "done") return null;
  if (submission !== null) {
    return (
      <Modal
        title="Start an agent"
        sentence={`${startVerb(submission)}: ${submission.id} ${submission.title}`}
        onClose={onClose}
      >
        <p role="status">Waiting for the daemon.</p>
      </Modal>
    );
  }

  const empty = tasks !== undefined && list.length === 0;
  return (
    <Modal
      title="Start an agent"
      sentence={startSentence(tasks, error)}
      onSubmit={submit}
      onClose={onClose}
      buttons={
        empty ? (
          <AppLink href={newTaskHref} className={buttonClassName}>
            Create a task
          </AppLink>
        ) : list.length === 0 ? undefined : (
          <Button type="submit" disabled={task === undefined}>
            {verb}
          </Button>
        )
      }
    >
      {tasks === undefined ? <ActionError message={error} /> : null}
      {list.length === 0 ? null : (
        <Field label="Task">
          {(control) => (
            <Select
              {...control}
              value={task?.id ?? ""}
              onChange={(event) => {
                setChosen(event.currentTarget.value);
                setSteering("");
                setFailure(null);
              }}
            >
              {task === undefined ? (
                <option value="" disabled>
                  Pick a task
                </option>
              ) : null}
              {list.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.id} {entry.title} ({entry.stageTitle ?? entry.stage}
                  {entry.status === "paused" ? ", paused" : ""})
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      {gone ? (
        <p className="t-meta" role="status">
          {chosen} no longer waits for an agent. Pick another task.
        </p>
      ) : null}
      {task === undefined ? null : <StartPlan task={task} settingsHref={settingsHref} />}
      {task !== undefined && !pausedWithoutAgent(task) ? (
        <SteeringPrompt value={steering} onChange={setSteering} />
      ) : null}
      <ActionError message={failure} />
    </Modal>
  );
}
