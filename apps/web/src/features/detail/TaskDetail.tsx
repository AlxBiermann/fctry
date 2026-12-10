import {
  DETAIL_TABS,
  stageOf,
  type DetailTab,
  type TaskDetail as TaskDetailData,
  type TaskPr,
} from "@fctry/core";
import { useEffect, useState, type ReactNode } from "react";
import {
  Button,
  Kv,
  Lamp,
  StageLine,
  Tabs,
  TextButton,
  VerdictBar,
  type KvItem,
  type TabItem,
} from "../../components/index.ts";
import { CI_LAMP, CiState, counted } from "../cards/index.ts";
import { ActionError } from "../settings/AdminLayout.tsx";
import { actionLabel, actionsOf, NOTE_PROMPTS, type DetailAction } from "./actions.ts";
import { ActivityTab } from "./ActivityTab.tsx";
import { ChangesTab } from "./ChangesTab.tsx";
import { DecisionsTab } from "./DecisionsTab.tsx";
import { rpc } from "../../lib/rpc.ts";
import { ageOf, apiFileUrl, areaTitle } from "./format.ts";
import { GatesTab } from "./GatesTab.tsx";
import { NoteDialog } from "./NoteDialog.tsx";
import { ProofsTab } from "./ProofsTab.tsx";
import { ReviewTab } from "./ReviewTab.tsx";
import { SpecTab } from "./SpecTab.tsx";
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
};

export interface TaskDetailProps {
  /** The `task.get` result. */
  task: TaskDetailData;
  /** What the tabs show beyond the task; undefined keys are still loading. */
  data: DetailTabData;
  /** The selected tab (search param `tab`); an unknown or missing tab selects the first. */
  tab?: string | undefined;
  onTabChange: (tab: string) => void;
  /** A header action; `note` is what the human wrote in its dialog, null when it has none. */
  onAction: (action: DetailAction, note: string | null) => void;
  /** Back to the task's board: the breadcrumb link and `Esc`. */
  onBack: () => void;
  /** The board this task belongs to, for the breadcrumb link. */
  boardHref: string;
  onSaveSpec?: (markdown: string, criteriaChanged: string | null) => void;
  onSelectRun?: (runId: string) => void;
  onSelectFindings?: (findings: { id: string; post: boolean }[]) => void;
  /** Launch controls (herdr launchers or the copy field), placed before the header actions. */
  launch?: ReactNode;
  /** herdr is on: `Copy prompt` beside `Start` and `Continue task`, the prompt instead of a launch. */
  onCopyPrompt?: ((launcher: "start" | "continue") => void) | undefined;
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

/**
 * The rows of the fact rail about a task's pull request: its state, the CI state, every CI step
 * with its state (linked to its run when one was reported), merge conflicts and staleness.
 */
function prFacts(pr: TaskPr | null): KvItem[] {
  if (pr === null) return [{ key: "PR", value: "none" }];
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

function factItems(task: TaskDetailData, now: number): KvItem[] {
  return [
    { key: "project", value: task.project.name },
    task.branch === null
      ? { key: "branch", value: "none" }
      : { key: "branch", value: task.branch, machine: true },
    {
      key: "agent",
      value: task.stale
        ? "No agent attached"
        : task.agent === null
          ? "none"
          : `${task.agent.label}${task.agent.harness === task.agent.label ? "" : ` on ${task.agent.harness}`}${task.agent.state === undefined ? "" : `, ${task.agent.state}`}`,
    },
    {
      key: "started",
      value: task.started_at === null ? "not started" : `${ageOf(task.started_at, now)} ago`,
    },
    ...prFacts(task.pr),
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

/** The task detail page: header, verdict bar, tabs and the fact rail. */
export function TaskDetail(props: TaskDetailProps) {
  const { task, data, onTabChange, onAction, onBack, tabRenderers = {} } = props;
  const clock = useClock();
  const now = props.now ?? clock;
  const files = props.files ?? DAEMON_FILES;
  const [prompting, setPrompting] = useState<DetailAction | null>(null);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || prompting !== null) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest("input, textarea, select, dialog") !== null)
      ) {
        return;
      }
      onBack();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onBack, prompting]);

  const verdict = verdictOf(task, now);
  const actions = actionsOf(task);
  const copyLauncher =
    actions.primary === "start" || actions.primary === "continue" ? actions.primary : null;
  const crumb = task.area === null ? task.process.title : areaTitle(task.area);

  const tabs: TabItem[] = task.process.detailTabs.map((id) => ({
    id,
    label: tabRenderers[id]?.label ?? TAB_LABELS[id],
  }));
  for (const [id, renderer] of Object.entries(tabRenderers)) {
    if (!tabs.some((tab) => tab.id === id)) tabs.push({ id, label: renderer.label });
  }
  const selected = tabs.find((tab) => tab.id === props.tab)?.id ?? tabs[0]?.id ?? "activity";
  // Diffs need the width: on the Changes tab the fact rail gives way to them.
  const wide = selected === "changes" && tabRenderers.changes === undefined;

  function run(action: DetailAction) {
    if (NOTE_PROMPTS[action] === undefined) onAction(action, null);
    else setPrompting(action);
  }

  function panel(id: string): ReactNode {
    const plugin = tabRenderers[id];
    if (plugin !== undefined) return plugin.render(task);
    if (!isBuiltinTab(id)) return null;
    switch (id) {
      case "ticket":
        return <TicketTab task={task} />;
      case "decisions":
        return <DecisionsTab decisions={data.decisions} />;
      case "spec":
        return (
          <SpecTab
            spec={data.spec}
            proofs={data.proofs}
            onSave={
              task.status === "done" ||
              task.status === "cancelled" ||
              stageOf(task.process, task.stage)?.terminal === true
                ? undefined
                : props.onSaveSpec
            }
          />
        );
      case "changes":
        return (
          <ChangesTab
            taskId={task.id}
            files={data.diffFiles}
            finished={task.status === "done" || task.status === "cancelled"}
            access={files}
          />
        );
      case "gates":
        return <GatesTab gate={data.gate} onSelectRun={props.onSelectRun} />;
      case "proofs":
        return <ProofsTab taskId={task.id} proofs={data.proofs} files={files} />;
      case "review":
        return (
          <ReviewTab
            review={data.review}
            onSelectFindings={
              task.process_id === "core/review" && task.stage === "triage"
                ? props.onSelectFindings
                : undefined
            }
            showPosted={
              task.process_id === "core/review" &&
              (task.stage === "posting" || task.stage === "posted")
            }
          />
        );
      case "activity":
        return <ActivityTab task={task} now={now} />;
    }
  }

  const prompt = prompting === null ? undefined : NOTE_PROMPTS[prompting];
  const disabled = props.pending === true;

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
            {props.launch}
            {actions.others.map((action) => (
              <TextButton
                key={action}
                disabled={disabled}
                onClick={() => {
                  run(action);
                }}
              >
                {actionLabel(action, task)}
              </TextButton>
            ))}
            {copyLauncher === null || props.onCopyPrompt === undefined ? null : (
              <TextButton
                disabled={disabled}
                onClick={() => {
                  props.onCopyPrompt?.(copyLauncher);
                }}
              >
                Copy prompt
              </TextButton>
            )}
            {actions.primary === null ? null : (
              <Button
                disabled={disabled}
                onClick={() => {
                  if (actions.primary !== null) run(actions.primary);
                }}
              >
                {actionLabel(actions.primary, task)}
              </Button>
            )}
          </div>
        </div>
        <div className={styles.stages}>
          <StageLine
            stages={task.process.stages.map((stage) => ({ id: stage.id, title: stage.title }))}
            current={task.stage}
          />
        </div>
        <VerdictBar
          fill={verdict.fill}
          machine={verdict.machine}
          verdict={`${verdict.text}${verdict.code ?? ""}`}
          {...(verdict.aside === null ? {} : { aside: verdict.aside })}
        >
          {verdict.text}
          {verdict.code === null ? null : <span className={styles.code}>{verdict.code}</span>}
        </VerdictBar>
        <ActionError message={props.error} />
      </header>
      <div className={styles.body} data-wide={wide ? "" : undefined}>
        <div className={styles.main}>
          <Tabs tabs={tabs} value={selected} onChange={onTabChange} label="Task">
            {panel(selected)}
          </Tabs>
        </div>
        {wide ? null : (
          <aside className={styles.rail} aria-label="Facts">
            <Kv items={factItems(task, now)} />
          </aside>
        )}
      </div>
      {prompting === null || prompt === undefined ? null : (
        <NoteDialog
          title={actionLabel(prompting, task)}
          sentence={prompt.sentence}
          label={prompt.label}
          required={prompt.required}
          onConfirm={(note) => {
            setPrompting(null);
            onAction(prompting, note);
          }}
          onClose={() => {
            setPrompting(null);
          }}
        />
      )}
    </article>
  );
}
