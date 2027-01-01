import {
  backTransition,
  DETAIL_TABS,
  stageOf,
  type Area,
  type DetailTab,
  type TaskDetail as TaskDetailData,
  type TaskPr,
} from "@fctry/core";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import {
  ActionMenu,
  Button,
  Kv,
  Lamp,
  StageLine,
  Tabs,
  TextButton,
  textButtonClassName,
  VerdictBar,
  type KvItem,
  type TabItem,
} from "../../components/index.ts";
import { errorText, rpc } from "../../lib/rpc.ts";
import { ACTIVITY_WORDS, liveActivity, roleLine, type RuntimeNames } from "../agents/runs.ts";
import { CI_LAMP, CiState, counted } from "../cards/index.ts";
import { runHref } from "../cards/link.tsx";
import { usePluginRuntimes } from "../plugin-ui/context.tsx";
import { ActionError } from "../settings/AdminLayout.tsx";
import {
  actionLabel,
  actionsOf,
  prRefOf,
  promptOf,
  type DetailAction,
  type PrRef,
} from "./actions.ts";
import { ActivityTab } from "./ActivityTab.tsx";
import { useChangeComments } from "./ChangeComments.tsx";
import { ChangesTab } from "./ChangesTab.tsx";
import { DecisionsTab } from "./DecisionsTab.tsx";
import { ageOf, apiFileUrl, areaTitle, statusWord } from "./format.ts";
import { GatesTab } from "./GatesTab.tsx";
import { imageTypeOf } from "./imageDiff.ts";
import { isHeld, type MoveRequest } from "./move.ts";
import { MoveDialog } from "./MoveDialog.tsx";
import { NoteDialog } from "./NoteDialog.tsx";
import { ProofsTab, type RemoveCriterion, type RemoveProof } from "./ProofsTab.tsx";
import { ReviewTab } from "./ReviewTab.tsx";
import { SpecTab, type SaveSpec } from "./SpecTab.tsx";
import styles from "./TaskDetail.module.css";
import { TicketTab } from "./TicketTab.tsx";
import type { DetailTabData, FileAccess, TabRenderers } from "./types.ts";
import { verdictOf } from "./verdict.ts";

const TAB_LABELS: Readonly<Record<DetailTab, string>> = {
  ticket: "Ticket",
  decisions: "Decisions",
  spec: "Spec",
  changes: "Changes",
  gates: "Gates",
  proofs: "Proofs",
  review: "Review",
  activity: "Activity",
};

/** Files from the daemon: artifacts by URL, transcripts fetched as text, diffs by command. */
export const DAEMON_FILES: FileAccess = {
  artifactUrl: (taskId, path) => apiFileUrl("artifacts", taskId, path),
  loadTranscript: async (taskId, path) => {
    const response = await fetch(apiFileUrl("transcripts", taskId, path));
    if (!response.ok) throw new Error(`transcript answered ${String(response.status)}`);
    return response.text();
  },
  loadDiff: (taskId, path, signal) => rpc("diff.file", { id: taskId, path }, signal),
  loadImage: async (taskId, path, side, signal) => {
    const response = await fetch(
      `/api/diff-blob?${new URLSearchParams({ id: taskId, path, side }).toString()}`,
      { signal },
    );
    if (!response.ok) throw new Error(`The image answered ${String(response.status)}.`);
    // Retyped by the extension without a copy: the daemon always answers octet-stream.
    return (await response.blob()).slice(0, undefined, imageTypeOf(path) ?? "");
  },
};

export interface TaskDetailProps {
  /** The `task.get` result. */
  task: TaskDetailData;
  /** What the tabs show beyond the task; undefined keys are still loading. */
  data: DetailTabData;
  /** Why a tab's data failed to load, by tab id; the tab shows it instead of its content. */
  errors?: Readonly<Partial<Record<string, string>>>;
  /**
   * The tab asked for (search param `tab`); a missing or unknown one selects the tab that shows
   * why the task needs the human, else the first.
   */
  tab?: string | undefined;
  onTabChange: (tab: string) => void;
  /** Actions with a dialog return their result so a rejection keeps the note open for retry. */
  onAction: (action: DetailAction, note: string | null) => Promise<void> | void;
  /** `Move task`: a human sets the stage and status past transitions and guards. */
  onOverride: (request: MoveRequest) => Promise<void> | void;
  /** Back to the task's board: the breadcrumb link and `Esc`. */
  onBack: () => void;
  /** The board this task belongs to, for the breadcrumb link. */
  boardHref: string;
  /** Opens another task (the parent or a child in the fact rail) without reloading the page. */
  onOpenTask?: (href: string) => void;
  onSaveSpec?: SaveSpec;
  /** Proofs tab: a human removes a proof, or a frozen criterion that cannot be proven. */
  onRemoveProof?: RemoveProof;
  onRemoveCriterion?: RemoveCriterion;
  onSelectRun?: (runId: string) => void;
  onSelectFindings?: (findings: { id: string; post: boolean }[]) => void;
  onAnswerDecision?: (decisionId: string, answer: string) => Promise<void>;
  /** Launch controls (runtime launchers or the copy field), placed before the header actions. */
  launch?: ReactNode;
  /** Plugin commands share the overflow with secondary task actions. */
  pluginActions?: ReactNode;
  /** Copy the prompt instead of starting or resuming a managed agent. */
  onCopyPrompt?: ((launcher: "start" | "continue") => void) | undefined;
  /** No connector can merge from fctry: a stage waiting for a merge says how to get one. */
  mergeHint?: boolean;
  /** Plugin tabs, and replacements of built-in ones, by tab id. */
  tabRenderers?: TabRenderers;
  /** An action is in flight: the header buttons are disabled. */
  pending?: boolean;
  /** The last action's error: what happened and the fix. */
  error?: string | null;
  /** The clock ages are measured against; defaults to now. */
  now?: number;
  files?: FileAccess;
}

function isBuiltinTab(id: string): id is DetailTab {
  return (DETAIL_TABS as readonly string[]).includes(id);
}

/** The route and the tab bar must agree on which panels can be opened and loaded. */
export function detailTabs(task: TaskDetailData, renderers: TabRenderers): TabItem[] {
  const ids = [...task.process.detailTabs];
  // Keep the process's first tab and put questions within reach on narrow screens.
  if (task.hasDecisions && !ids.includes("decisions")) ids.splice(1, 0, "decisions");
  const tabs: TabItem[] = ids.map((id) => ({
    id,
    label: renderers[id]?.label ?? TAB_LABELS[id],
  }));
  for (const [id, renderer] of Object.entries(renderers)) {
    if (!tabs.some((tab) => tab.id === id)) tabs.push({ id, label: renderer.label });
  }
  return tabs;
}

/** The tab a page opens: the one asked for, else the one that shows the reason, else the first. */
export function selectedTab(
  task: TaskDetailData,
  tabs: readonly string[],
  requested: string | undefined,
): string | undefined {
  if (requested !== undefined && tabs.includes(requested)) return requested;
  const reason = task.attention?.tab;
  if (reason !== undefined && tabs.includes(reason)) return reason;
  return tabs[0];
}

/**
 * `Esc` goes back to the board unless it belongs to something else: a field, a dialog, or a plugin
 * element, whose shadow DOM retargets the event to its host.
 */
export function escapeLeaves(event: KeyboardEvent): boolean {
  if (event.key !== "Escape" || event.defaultPrevented) return false;
  const path = event.composedPath();
  if (
    path.some(
      (node) =>
        node instanceof ShadowRoot || (node instanceof HTMLElement && node.localName.includes("-")),
    )
  ) {
    return false;
  }
  const origin = path[0] ?? event.target;
  return !(
    origin instanceof HTMLElement &&
    (origin.isContentEditable || origin.closest("input, textarea, select, dialog") !== null)
  );
}

/** A link inside the app that the page opens itself on a plain click. */
function AppLink({
  href,
  onOpen,
  children,
}: {
  href: string;
  onOpen: ((href: string) => void) | undefined;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      onClick={(event: MouseEvent) => {
        if (onOpen === undefined) return;
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        onOpen(href);
      }}
    >
      {children}
    </a>
  );
}

/** A related task as the fact rail links it: id in mono, then its title. */
interface Related {
  id: string;
  title: string;
  area: Area | null;
}

function relatedLink(task: Related, onOpen: ((href: string) => void) | undefined): ReactNode {
  const content = (
    <>
      <span className="mono">{task.id}</span> {task.title}
    </>
  );
  return task.area === null ? (
    content
  ) : (
    <AppLink href={`/${task.area}/${task.id}`} onOpen={onOpen}>
      {content}
    </AppLink>
  );
}

/**
 * The rows of the fact rail about a task's pull request: its state, the CI state, every CI step
 * with its state (linked to its run when one was reported), merge conflicts and staleness. A task
 * that has not opened one names the pull request it reviews or bumps.
 */
function prFacts(task: TaskDetailData): KvItem[] {
  const pr: TaskPr | null = task.pr;
  if (pr === null) {
    const named = prRefOf(task);
    return [
      named === null
        ? { key: "PR", value: "none" }
        : {
            key: "PR",
            value: (
              <a href={named.url} target="_blank" rel="noreferrer">
                <span className="mono">#{named.number}</span>
              </a>
            ),
          },
    ];
  }
  const items: KvItem[] = [
    {
      key: "PR",
      value: (
        <a href={pr.url} target="_blank" rel="noreferrer">
          <span className="mono">#{pr.number}</span> {pr.state}
        </a>
      ),
    },
  ];
  if (pr.ci !== undefined) items.push({ key: "CI", value: <CiState ci={pr.ci} /> });
  if (pr.checks !== undefined && pr.checks.length > 0) {
    items.push({
      key: "CI steps",
      value: (
        <ul role="list" className={styles.steps}>
          {pr.checks.map((check) => (
            <li key={check.name}>
              <span aria-hidden="true" className={styles.stepLamp}>
                <Lamp state={CI_LAMP[check.state]} green={pr.ci === "passing"} />
              </span>
              <span>
                {check.url === undefined ? (
                  check.name
                ) : (
                  <a href={check.url} target="_blank" rel="noreferrer">
                    {check.name}
                  </a>
                )}{" "}
                <span className={styles.stepState}>{check.state}</span>
              </span>
            </li>
          ))}
        </ul>
      ),
    });
  }
  if (pr.conflicts === true) {
    items.push({ key: "merge", value: <strong className={styles.hold}>Merge conflicts</strong> });
  }
  if (pr.behind !== undefined && pr.behind > 0) {
    items.push({
      key: "base",
      value: `Stale: ${counted(pr.behind, "commit", "commits")} behind its base`,
    });
  }
  return items;
}

function factItems(
  task: TaskDetailData,
  now: number,
  onOpen: ((href: string) => void) | undefined,
  runtimes: RuntimeNames,
): KvItem[] {
  return [
    { key: "project", value: task.project.name },
    ...(task.status !== "active"
      ? [{ key: "status", value: statusWord(task.status) }]
      : isHeld(task)
        ? [{ key: "status", value: "active, automation held" }]
        : []),
    task.branch === null
      ? { key: "branch", value: "none" }
      : { key: "branch", value: task.branch, machine: true },
    {
      key: "agent",
      value: task.stale ? (
        "No agent attached"
      ) : task.agent?.runId !== undefined ? (
        <AppLink href={runHref(task.agent.runId, task.project_id)} onOpen={onOpen}>
          {agentFact(task.agent, runtimes)}
        </AppLink>
      ) : (
        agentFact(task.agent, runtimes)
      ),
    },
    {
      key: "started",
      value: task.started_at === null ? "not started" : `${ageOf(task.started_at, now)} ago`,
    },
    ...prFacts(task),
    ...(task.parent === null
      ? []
      : [{ key: "made from", value: relatedLink(task.parent, onOpen) }]),
    ...(task.children.length === 0
      ? []
      : [
          {
            key: "made into",
            value: (
              <ul role="list" className={styles.steps}>
                {task.children.map((child) => (
                  <li key={child.id}>{relatedLink(child, onOpen)}</li>
                ))}
              </ul>
            ),
          },
        ]),
    ...(task.worktree_path === null
      ? []
      : [{ key: "worktree", value: task.worktree_path, machine: true }]),
  ];
}

/** The current time, ticking every 30 s so ages such as `2 h ago` stay true on an open page. */
function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 30_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}

/** The process sends reviewed work back for fixes, so its review rounds are counted. */
function hasFixRounds(task: TaskDetailData): boolean {
  return task.process.stages.some(
    (stage) => stage.role === "reviewer" && backTransition(task.process, stage.id) !== null,
  );
}

/** The index of the human stage where findings are chosen to post; -1 when the process has none. */
function triageIndex(task: TaskDetailData): number {
  return task.process.stages.findIndex(
    (stage) => stage.driver === "human" && stage.card === "findings",
  );
}

function agentFact(agent: TaskDetailData["agent"], runtimes: RuntimeNames): string {
  if (agent === null) return "none";
  if (agent.run && agent.runId === undefined) return `Last: ${roleLine(agent.run, runtimes)}`;
  const name = agent.run
    ? roleLine(agent.run, runtimes)
    : agent.harness === agent.label
      ? agent.label
      : `${agent.label} on ${agent.harness}`;
  if (agent.runId !== undefined)
    return `${name}, ${ACTIVITY_WORDS[liveActivity(agent)].toLowerCase()}`;
  return agent.state === undefined ? name : `${name}, ${agent.state}`;
}

/** The verdict sentence; where it names the task's pull request, the number links to it. */
function verdictText(text: string, pr: PrRef | null): ReactNode {
  if (pr === null) return text;
  const name = `#${String(pr.number)}`;
  const at = text.search(new RegExp(`${name}(?!\\d)`));
  if (at === -1) return text;
  return (
    <>
      {text.slice(0, at)}
      <a href={pr.url} target="_blank" rel="noreferrer">
        {name}
      </a>
      {text.slice(at + name.length)}
    </>
  );
}

/** The task detail page: header, verdict bar, tabs and the fact rail. */
export function TaskDetail(props: TaskDetailProps) {
  const { task, data, onTabChange, onAction, onBack, tabRenderers = {} } = props;
  const runtimes = usePluginRuntimes(task.project_id);
  const clock = useClock();
  const now = props.now ?? clock;
  const files = props.files ?? DAEMON_FILES;
  const comments = useChangeComments(task, data.diffFiles?.changeKey ?? null);
  const [dialog, setDialog] = useState<{
    action: DetailAction;
    title: string;
    stage: string;
  } | null>(null);
  const prompting = dialog?.action ?? null;
  /** The open move dialog: a free move, or the resume of a held stage. */
  const [moving, setMoving] = useState<"move" | "resume" | null>(null);
  const [editingSpec, setEditingSpec] = useState(false);
  /** The failure of the open dialog's last attempt; it belongs to the dialog, not the header. */
  const dialogError = useRef<string | null>(null);
  /** A dialog failure the human dismissed: the header does not show it again. */
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  /** The open spec editor was shown once: from then on it stays mounted on other tabs too. */
  const [draftShown, setDraftShown] = useState(false);
  const error = props.error ?? null;
  // Adjusted during render, not in an effect: a changed error ends the dismissal at once.
  if (dismissedError !== null && error !== dismissedError) setDismissedError(null);

  const verdict = verdictOf(task, now);
  const crumb = task.area === null ? task.process.title : areaTitle(task.area);
  const closed =
    task.status === "done" ||
    task.status === "cancelled" ||
    stageOf(task.process, task.stage)?.terminal === true;

  const tabs = detailTabs(task, tabRenderers);
  // The built-in editor holds a draft: it stays mounted on other tabs and blocks approval.
  const specDraft =
    editingSpec &&
    !closed &&
    props.onSaveSpec !== undefined &&
    tabRenderers.spec === undefined &&
    tabs.some((tab) => tab.id === "spec");
  const actions = actionsOf(task, { review: data.review, editingSpec: specDraft });

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      // An open spec editor holds a draft that leaving would lose.
      if (prompting === null && moving === null && !specDraft && escapeLeaves(event)) onBack();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onBack, prompting, moving, specDraft]);

  const copyLauncher =
    actions.primary === "start" || actions.primary === "continue" ? actions.primary : null;
  const selected =
    selectedTab(
      task,
      tabs.map((tab) => tab.id),
      props.tab,
    ) ?? "activity";
  // The editor mounts where it is first seen, so its autoFocus lands; it then keeps its draft.
  const keepDraft = specDraft && (draftShown || selected === "spec");
  if (keepDraft !== draftShown) setDraftShown(keepDraft);
  // Diffs need the width: on the Changes tab the fact rail gives way to them.
  const wide = selected === "changes" && tabRenderers.changes === undefined;

  function run(action: DetailAction) {
    if (action === "write-spec") {
      setEditingSpec(true);
      onTabChange("spec");
      return;
    }
    if (promptOf(action, task, { review: data.review }) === null) void onAction(action, null);
    else setDialog({ action, title: actionLabel(action, task), stage: task.stage });
  }

  async function confirm(runAction: () => Promise<void> | void) {
    try {
      await runAction();
      dialogError.current = null;
    } catch (failure) {
      dialogError.current = errorText(failure);
      throw failure;
    }
  }

  function closeDialog() {
    // Only a dialog that failed dismisses its failure; closing another keeps that dismissal.
    if (dialogError.current !== null) setDismissedError(dialogError.current);
    dialogError.current = null;
    setDialog(null);
    setMoving(null);
  }

  function panel(id: string): ReactNode {
    const plugin = tabRenderers[id];
    if (plugin !== undefined) return plugin.render(task);
    if (!isBuiltinTab(id)) return null;
    const error = props.errors?.[id];
    if (error !== undefined) return <ActionError message={error} />;
    const at = task.process.stages.findIndex((stage) => stage.id === task.stage);
    const triage = triageIndex(task);
    switch (id) {
      case "ticket":
        return <TicketTab task={task} />;
      case "decisions":
        return (
          <DecisionsTab
            decisions={data.decisions}
            onAnswer={closed ? undefined : props.onAnswerDecision}
          />
        );
      case "spec":
        return (
          <SpecTab
            spec={data.spec}
            proofs={data.proofs}
            onSave={closed ? undefined : props.onSaveSpec}
            editing={editingSpec}
            onEditingChange={setEditingSpec}
          />
        );
      case "changes":
        return (
          <>
            {comments.panel}
            <ChangesTab
              taskId={task.id}
              files={data.diffFiles}
              finished={task.status === "done" || task.status === "cancelled"}
              onComment={closed ? undefined : comments.onComment}
              access={files}
            />
          </>
        );
      case "gates":
        return <GatesTab gate={data.gate} onSelectRun={props.onSelectRun} />;
      case "proofs":
        return (
          <ProofsTab
            taskId={task.id}
            proofs={data.proofs}
            files={files}
            onRemoveProof={closed ? undefined : props.onRemoveProof}
            onRemoveCriterion={closed ? undefined : props.onRemoveCriterion}
          />
        );
      case "review":
        return (
          <ReviewTab
            review={data.review}
            onSelectFindings={
              triage !== -1 && at === triage && task.status === "active"
                ? props.onSelectFindings
                : undefined
            }
            showPosted={triage !== -1 && at > triage}
            fixRounds={hasFixRounds(task)}
          />
        );
      case "activity":
        return <ActivityTab task={task} now={now} />;
    }
  }

  const prompt = prompting === null ? null : promptOf(prompting, task, { review: data.review });
  // A note drafted before a stage change must never turn into a PR return on submit.
  const noteChanged =
    dialog?.action === "note" &&
    (dialog.stage !== task.stage ||
      dialog.title !== actionLabel("note", task) ||
      !actions.others.includes("note"));
  const disabled = props.pending === true;
  const held = isHeld(task);
  const mergeHint =
    props.mergeHint === true && actions.openPr !== null && task.actions.length === 0;

  return (
    <article className={styles.page} aria-labelledby="task-title">
      <header className={styles.header}>
        <nav aria-label="Breadcrumb" className={styles.crumb}>
          <a
            href={props.boardHref}
            onClick={(event) => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
              event.preventDefault();
              onBack();
            }}
          >
            {crumb}
          </a>
          <span aria-hidden="true"> / </span>
          <span className="mono" aria-current="page">
            {task.id}
          </span>
        </nav>
        <div className={styles.titleRow}>
          <h1 id="task-title" className={styles.title}>
            {task.title}
          </h1>
          <div className={styles.actions}>
            {task.attention?.tab === "decisions" && selected !== "decisions" ? (
              <TextButton
                onClick={() => {
                  onTabChange("decisions");
                }}
              >
                View questions
              </TextButton>
            ) : null}
            {actions.openPr === null ? null : (
              <a
                className={textButtonClassName}
                href={actions.openPr.url}
                target="_blank"
                rel="noreferrer"
              >
                Open pull request
              </a>
            )}
            {props.launch}
            {actions.others.map((action) =>
              action === "send-back" || action === "post-empty" ? (
                <TextButton
                  key={action}
                  disabled={disabled}
                  onClick={() => {
                    run(action);
                  }}
                >
                  {actionLabel(action, task)}
                </TextButton>
              ) : null,
            )}
            {actions.primary === null ? null : (
              <Button
                disabled={disabled || actions.primaryDisabled}
                onClick={() => {
                  if (actions.primary !== null) run(actions.primary);
                }}
              >
                {actionLabel(actions.primary, task)}
              </Button>
            )}
            <ActionMenu label="More task actions" disabled={disabled}>
              {copyLauncher !== null && props.onCopyPrompt ? (
                <button type="button" onClick={() => props.onCopyPrompt?.(copyLauncher)}>
                  Copy prompt
                </button>
              ) : null}
              {props.pluginActions}
              {actions.others.map((action) =>
                action === "note" || action === "pause" || action === "override" ? (
                  <button
                    type="button"
                    key={action}
                    onClick={() => {
                      run(action);
                    }}
                  >
                    {actionLabel(action, task)}
                  </button>
                ) : null,
              )}
              <button
                type="button"
                onClick={() => {
                  setMoving("move");
                }}
              >
                Move task…
              </button>
              {actions.others.includes("cancel") ? (
                <button
                  type="button"
                  data-danger
                  onClick={() => {
                    run("cancel");
                  }}
                >
                  Cancel task
                </button>
              ) : null}
            </ActionMenu>
          </div>
        </div>
        {actions.explanation === null ? null : (
          <p className={styles.explanation}>
            {actions.explanation}
            {mergeHint ? (
              <>
                {" "}
                <AppLink href="/plugins/github" onOpen={props.onOpenTask}>
                  Enable the GitHub connector
                </AppLink>{" "}
                to merge from here.
              </>
            ) : null}
          </p>
        )}
        <div className={styles.stages}>
          <StageLine
            stages={task.process.stages.map((stage) => ({ id: stage.id, title: stage.title }))}
            current={task.stage}
          />
        </div>
        {held ? (
          <div className={styles.held}>
            <p>
              Automation is held in {stageOf(task.process, task.stage)?.title ?? task.stage}: no
              agent starts and no gate runs until you resume it.
            </p>
            <TextButton
              disabled={disabled}
              onClick={() => {
                setMoving("resume");
              }}
            >
              Resume automation…
            </TextButton>
          </div>
        ) : (
          <div className={styles.verdict} data-edge={verdict.edge ? "" : undefined}>
            <VerdictBar
              fill={verdict.fill}
              machine={verdict.machine}
              verdict={`${verdict.text}${verdict.code ?? ""}`}
              {...(verdict.aside === null ? {} : { aside: verdict.aside })}
            >
              {verdictText(verdict.text, prRefOf(task))}
              {verdict.code === null ? null : <span className={styles.code}>{verdict.code}</span>}
            </VerdictBar>
          </div>
        )}
        {prompting === null && moving === null && error !== dismissedError ? (
          <ActionError message={error} />
        ) : null}
      </header>
      <div className={styles.body} data-wide={wide ? "" : undefined}>
        <div className={styles.main}>
          <Tabs tabs={tabs} value={selected} onChange={onTabChange} label="Task">
            {/* Keep the draft, its base hash and any pending save together across tab changes. */}
            {keepDraft ? <div hidden={selected !== "spec"}>{panel("spec")}</div> : null}
            {keepDraft && selected === "spec" ? null : panel(selected)}
          </Tabs>
        </div>
        {wide ? null : (
          <aside className={styles.rail} aria-label="Facts">
            <Kv items={factItems(task, now, props.onOpenTask, runtimes)} />
          </aside>
        )}
      </div>
      {prompting === null || prompt === null ? null : (
        <NoteDialog
          title={noteChanged ? dialog.title : actionLabel(prompting, task)}
          confirmLabel={noteChanged ? null : actionLabel(prompting, task)}
          sentence={
            noteChanged
              ? "The task changed. Copy your draft and reopen the action to check what it will do."
              : prompt.sentence
          }
          note={prompt.note}
          onConfirm={(note) => confirm(() => onAction(prompting, note))}
          onClose={closeDialog}
        />
      )}
      {moving === null ? null : (
        <MoveDialog
          task={task}
          resume={moving === "resume"}
          onConfirm={(request) => confirm(() => props.onOverride(request))}
          onClose={closeDialog}
        />
      )}
    </article>
  );
}
