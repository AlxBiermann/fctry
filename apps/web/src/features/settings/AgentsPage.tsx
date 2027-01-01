import {
  DEFAULT_RUNTIME_COMMANDS,
  HERDR_AGENT_KINDS,
  MAX_AGENT_GUIDANCE,
  MAX_AGENT_RETRIES,
  MAX_CONCURRENT_AGENTS,
  SCHEDULER_DEFAULTS,
  SESSION_ROLES,
  agentRuntimeIdSchema,
  processAgentsSchema,
  runtimeCommand,
  runtimePluginId,
  schedulerPatchSchema,
  type AgentRuntimeId,
  type AgentRuntimeInfo,
  type AgentsView,
  type ModelHint,
  type ProcessAgents,
  type RuntimeChoice,
  type Scheduler,
  type SchedulerPatch,
  type SessionRole,
} from "@fctry/core";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  Button,
  cx,
  Disclosure,
  Field,
  Input,
  Select,
  TextButton,
  Textarea,
  textButtonClassName,
} from "../../components/index.ts";
import { runtimeName } from "../agents/runs.ts";
import { AppLink } from "../cards/link.tsx";
import { ActionError, AdminPage, AdminSection, Checkbox, errorMessage } from "./AdminLayout.tsx";
import styles from "./AgentsPage.module.css";

/** Effort levels the harnesses know, offered as suggestions; any word is accepted. */
export const EFFORT_SUGGESTIONS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

const ROLE_TITLES: Record<SessionRole, string> = { worker: "Worker", reviewer: "Reviewer" };

/** The runtimes in the words of the choice: where the agent runs. */
const RUNTIME_TITLES: Partial<Record<AgentRuntimeId, string>> = {
  herdr: "herdr terminal",
  acp: "ACP agent, headless",
  pi: "Pi in RPC mode, headless",
  t3: "T3 Code",
};

/** The runtimes in a process's summary line, where "headless" goes without saying. */
const RUNTIME_SHORT = {
  herdr: "herdr terminal",
  acp: "ACP agent",
  pi: "Pi in RPC mode",
  t3: "T3 Code",
};

type Catalog = AgentsView["runtimes"];

function isInactive(kind: AgentRuntimeId, runtimes: Catalog) {
  return (
    runtimes !== undefined &&
    runtimePluginId(kind) !== null &&
    !runtimes.some((entry) => entry.id === kind && entry.enabled)
  );
}

function pluginHref(pluginId: string) {
  return `/plugins/${encodeURIComponent(pluginId)}`;
}

function AgentPlugins({ runtimes }: { runtimes: AgentRuntimeInfo[] }) {
  return (
    <AdminSection
      title="Agent plugins"
      note="Enable the plugins you want, then choose a runtime for each role below. ACP and Pi are built in."
    >
      {runtimes.length === 0 ? (
        <p className="t-meta">
          No agent plugins here. <AppLink href="/plugins">Browse plugins</AppLink>
        </p>
      ) : (
        <ul className={styles.providers} role="list">
          {runtimes.map(({ id, pluginId, name, description, enabled }) => (
            <li className={styles.provider} key={id}>
              <div className={styles.providerLabel}>
                <strong>{name}</strong>
                <span className="t-meta">{enabled ? "Active" : "Inactive"}</span>
              </div>
              {description && <span className={styles.providerSummary}>{description}</span>}
              <div className={styles.providerActions}>
                {id === "herdr" && enabled ? (
                  <AppLink href="/settings#herdr">Client and defaults</AppLink>
                ) : null}
                <AppLink href={pluginHref(pluginId)}>
                  {enabled ? "Manage" : "Review"} <span className="visually-hidden">{name} </span>
                  plugin
                </AppLink>
              </div>
            </li>
          ))}
        </ul>
      )}
    </AdminSection>
  );
}

/** The key of the limits among the parts of the page with unsaved changes; no process ref. */
const LIMITS = "limits";

const LIST = new Intl.ListFormat("en", { type: "conjunction" });

/** Marks a part of the page as edited and not saved, or as saved again. */
type MarkDirty = (key: string, dirty: boolean) => void;

type ProcessView = AgentsView["processes"][number];
type StageView = ProcessView["stages"][number];

export interface AgentsPageProps {
  view: AgentsView;
  /**
   * Saves a process's values: `settings.set` for all projects, `project.update` for the project
   * of the view. null removes them. A rejection shows its message under the process.
   */
  onSave: (process: string, entry: ProcessAgents | null) => void | Promise<void>;
  /** Shows the values for all projects; offered while the view is one project's. */
  onShowAll?: () => void;
  /** Links to the other pages of Settings. */
  nav?: ReactNode;
  t3Connection?: ReactNode;
  /** `config.herdr.enabled`: a role without a runtime runs in herdr, else its prompt is copied. */
  herdrEnabled?: boolean;
  /** `config.scheduler`; without it the page leaves the limits out. */
  scheduler?: Scheduler;
  /**
   * Saves the limits with `settings.set`, offered for all projects only. A rejection shows its
   * message under the limits.
   */
  onSchedulerSave?: (patch: SchedulerPatch) => void | Promise<void>;
}

/**
 * Settings, Agents: per process, where each role's agent runs and what it starts, and the model
 * each agent stage asks for, for all projects or for the project chosen in the sidebar. Each
 * process folds to a summary of its roles; edited parts stay listed in a bar until saved.
 */
export function AgentsPage({
  view,
  onSave,
  onShowAll,
  nav,
  t3Connection,
  herdrEnabled = false,
  scheduler,
  onSchedulerSave,
}: AgentsPageProps) {
  const { project } = view;
  // The processes start folded to their summary; the open ones show their editor. A folded
  // editor stays mounted, so its draft survives folding.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [dirty, setDirty] = useState<ReadonlySet<string>>(() => new Set());
  const toggles = useRef(new Map<string, HTMLButtonElement>());
  const limits = useRef<HTMLDivElement>(null);
  const markDirty = useCallback<MarkDirty>((key, value) => {
    setDirty((current) => {
      if (current.has(key) === value) return current;
      const next = new Set(current);
      if (value) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  function setProcessOpen(ref: string, value: boolean) {
    setOpen((current) => {
      if (current.has(ref) === value) return current;
      const next = new Set(current);
      if (value) next.add(ref);
      else next.delete(ref);
      return next;
    });
  }

  /** Opens an edited part and moves focus there; focusing scrolls it into view. */
  function goTo(key: string) {
    if (key === LIMITS) {
      limits.current?.querySelector("input")?.focus();
      return;
    }
    setProcessOpen(key, true);
    toggles.current.get(key)?.focus();
  }

  const pending = [
    ...(dirty.has(LIMITS) ? [{ key: LIMITS, title: "Limits" }] : []),
    ...view.processes
      .filter((process) => dirty.has(process.ref))
      .map((process) => ({ key: process.ref, title: process.title })),
  ];
  return (
    <AdminPage
      title="Settings"
      nav={nav}
      summary={
        project === null
          ? "Agents of every project. Choose a project in the sidebar to give it its own."
          : `Agents of ${project.name}. An empty field takes the value for all projects.`
      }
      actions={
        project === null || onShowAll === undefined ? undefined : (
          <TextButton onClick={onShowAll}>Show all projects</TextButton>
        )
      }
    >
      {view.runtimes ? <AgentPlugins runtimes={view.runtimes} /> : null}
      {isInactive("t3", view.runtimes) ? null : t3Connection}
      <AdminSection
        title="Processes"
        note="Set working preferences for each process and choose where its workers and reviewers run."
      >
        <ul role="list" className={styles.processes}>
          {view.processes.map((process) => (
            <ProcessEditor
              key={`${project?.id ?? ""}:${process.ref}`}
              process={process}
              saved={(project === null ? view.defaults : view.overrides)?.[process.ref] ?? null}
              inherited={project === null ? null : (view.defaults[process.ref] ?? {})}
              projectHarness={project?.harness ?? null}
              herdrEnabled={herdrEnabled && !isInactive("herdr", view.runtimes)}
              runtimes={view.runtimes}
              open={open.has(process.ref)}
              onOpenChange={(value) => {
                setProcessOpen(process.ref, value);
              }}
              toggleRef={(element) => {
                if (element === null) toggles.current.delete(process.ref);
                else toggles.current.set(process.ref, element);
              }}
              markDirty={markDirty}
              onSave={(entry) => onSave(process.ref, entry)}
            />
          ))}
        </ul>
      </AdminSection>
      {scheduler === undefined ? null : (
        <div ref={limits} className={styles.anchor}>
          <LimitsSection
            scheduler={scheduler}
            onSave={project === null ? onSchedulerSave : undefined}
            markDirty={markDirty}
          />
        </div>
      )}
      {pending.length === 0 ? null : (
        <aside className={styles.pending} aria-label="Unsaved changes">
          <p className={styles.pendingText}>
            {`Unsaved changes in ${LIST.format(pending.map((part) => part.title))}.`}
          </p>
          <div className={styles.pendingActions}>
            {pending.map((part) => (
              <TextButton
                key={part.key}
                onClick={() => {
                  goTo(part.key);
                }}
              >
                Go to {part.title}
              </TextButton>
            ))}
          </div>
        </aside>
      )}
      <datalist id="fctry-agent-kinds">
        {HERDR_AGENT_KINDS.map((kind) => (
          <option key={kind} value={kind} />
        ))}
      </datalist>
      <datalist id="fctry-efforts">
        {EFFORT_SUGGESTIONS.map((effort) => (
          <option key={effort} value={effort} />
        ))}
      </datalist>
    </AdminPage>
  );
}

interface HintDraft {
  key: number;
  program: string;
  model: string;
  effort: string;
}

/** A role's runtime as edited; `""` leaves the role to the default or to all projects. */
interface RuntimeDraft {
  kind: AgentRuntimeId | "";
  /** Kept while herdr is chosen, so switching back to a headless runtime restores it. */
  command: string;
  instanceId: string;
  model: string;
  /** Separate drafts prevent options from crossing plugin boundaries when switching. */
  options: Record<string, Record<string, string>>;
}

interface Draft {
  guidance: string;
  harness: Record<SessionRole, string>;
  runtime: Record<SessionRole, RuntimeDraft>;
  stages: Record<string, HintDraft[]>;
}

function toRuntimeDraft(choice: RuntimeChoice | undefined): RuntimeDraft {
  return {
    kind: choice?.kind ?? "",
    command: choice?.command ?? "",
    instanceId: choice?.modelSelection?.instanceId ?? "",
    model: choice?.modelSelection?.model ?? "",
    options: choice?.options ? { [choice.kind]: choice.options } : {},
  };
}

/** A plugin update can retire options. Keep them visible until the user removes them. */
function retiredOptions(draft: RuntimeDraft, plugin: AgentRuntimeInfo | undefined): string[] {
  if (!plugin?.enabled || draft.kind !== plugin.id) return [];
  return Object.keys(draft.options[draft.kind] ?? {}).filter(
    (key) => !plugin.fields.some((field) => field.key === key),
  );
}

/** Serialize only the selected runtime, leaving other providers' drafts in the editor. */
function toChoice(draft: RuntimeDraft): RuntimeChoice | null {
  if (draft.kind === "") return null;
  if (draft.kind === "t3") {
    const instanceId = draft.instanceId.trim();
    const model = draft.model.trim();
    return instanceId || model
      ? { kind: "t3", modelSelection: { instanceId, model } }
      : { kind: "t3" };
  }
  if (draft.kind.startsWith("plugin/")) {
    const options = Object.fromEntries(
      Object.entries(draft.options[draft.kind] ?? {}).flatMap(([key, value]) =>
        value.trim() ? [[key, value.trim()]] : [],
      ),
    );
    return Object.keys(options).length ? { kind: draft.kind, options } : { kind: draft.kind };
  }
  const command = draft.command.trim();
  return draft.kind === "herdr" || command === ""
    ? { kind: draft.kind }
    : { kind: draft.kind, command };
}

function toDraft(entry: ProcessAgents | null, agentStages: readonly StageView[]): Draft {
  let key = 0;
  const stages: Record<string, HintDraft[]> = {};
  for (const stage of agentStages) {
    stages[stage.id] = Object.entries(entry?.stages?.[stage.id] ?? {}).map(([program, hint]) => ({
      key: key++,
      program,
      model: hint.model ?? "",
      effort: hint.effort ?? "",
    }));
  }
  return {
    guidance: entry?.guidance ?? "",
    harness: {
      worker: entry?.harness?.worker ?? "",
      reviewer: entry?.harness?.reviewer ?? "",
    },
    runtime: {
      worker: toRuntimeDraft(entry?.runtime?.worker),
      reviewer: toRuntimeDraft(entry?.runtime?.reviewer),
    },
    stages,
  };
}

/** What the draft saves, without row keys, for comparing two drafts. */
function canonical(draft: Draft): string {
  return JSON.stringify({
    guidance: draft.guidance.trim(),
    harness: SESSION_ROLES.map((role) => draft.harness[role].trim()),
    runtime: SESSION_ROLES.map((role) => toChoice(draft.runtime[role])),
    stages: Object.entries(draft.stages).map(([stage, rows]) => [
      stage,
      rows.map((row) => [row.program.trim(), row.model.trim(), row.effort.trim()]),
    ]),
  });
}

/** The draft as a process entry (null when empty), or the problems that stop saving it. */
function parseDraft(
  draft: Draft,
  stageTitle: (id: string) => string,
  runtimes: Catalog,
  saved: ProcessAgents | null,
): { entry: ProcessAgents | null } | { problems: string[] } {
  const problems: string[] = [];
  const entry: ProcessAgents = {};
  const guidance = draft.guidance.trim();
  if (guidance) entry.guidance = guidance;
  for (const role of SESSION_ROLES) {
    const harness = draft.harness[role].trim();
    if (harness !== "") entry.harness = { ...entry.harness, [role]: harness };
    let choice = toChoice(draft.runtime[role]);
    if (choice && runtimes) {
      const { kind } = choice;
      const provider = runtimes.find((entry) => entry.id === kind);
      if (isInactive(kind, runtimes)) {
        const previous = saved?.runtime?.[role];
        if (
          previous &&
          JSON.stringify(toChoice(toRuntimeDraft(previous))) === JSON.stringify(choice)
        )
          choice = previous;
        else
          problems.push(
            `The ${role} plugin is inactive. Enable it, discard changes or choose another runtime.`,
          );
      }
      if (provider?.enabled) {
        if (retiredOptions(draft.runtime[role], provider).length)
          problems.push(
            `For the ${role}, remove the options that ${provider.name} no longer uses.`,
          );
        for (const field of provider.fields) {
          if (field.required && !choice.options?.[field.key]) {
            problems.push(`For the ${role}, fill in “${field.label}” for ${provider.name}.`);
          }
        }
      }
    }
    if (
      choice?.modelSelection &&
      (!choice.modelSelection.instanceId || !choice.modelSelection.model)
    )
      problems.push(
        `For the ${role}, enter both the T3 Code provider ID and model or leave both empty.`,
      );
    if (choice !== null) entry.runtime = { ...entry.runtime, [role]: choice };
  }
  for (const [stage, rows] of Object.entries(draft.stages)) {
    const hints: Record<string, ModelHint> = {};
    rows.forEach((row, index) => {
      const [program, model, effort] = [row.program.trim(), row.model.trim(), row.effort.trim()];
      if (program === "" && model === "" && effort === "") return;
      const where = `${stageTitle(stage)}, model ${String(index + 1)}`;
      if (program === "") problems.push(`${where}: name the harness it is for, such as claude.`);
      else if (model === "" && effort === "") problems.push(`${where}: give a model or an effort.`);
      else if (program in hints) problems.push(`${where}: ${program} is listed twice.`);
      else
        hints[program] = {
          ...(model === "" ? {} : { model }),
          ...(effort === "" ? {} : { effort }),
        };
    });
    if (Object.keys(hints).length > 0) entry.stages = { ...entry.stages, [stage]: hints };
  }
  if (problems.length > 0) return { problems };
  const parsed = processAgentsSchema.safeParse(entry);
  if (!parsed.success) {
    return {
      problems: parsed.error.issues.map((issue) => {
        const [group, key, program] = issue.path.map(String);
        if (group === "guidance") return `Working preferences: ${issue.message}.`;
        if (group === "harness") {
          return `${ROLE_TITLES[key as SessionRole]} harness: ${issue.message}.`;
        }
        if (group === "runtime" && program === "options") {
          return `${ROLE_TITLES[key as SessionRole]} plugin settings: ${issue.message}.`;
        }
        if (group === "runtime") {
          return `${ROLE_TITLES[key as SessionRole]} command: ${issue.message}.`;
        }
        return `${stageTitle(key ?? "")}, ${program ?? "model"}: ${issue.message}.`;
      }),
    };
  }
  return { entry: Object.keys(entry).length === 0 ? null : entry };
}

/** What runs one role's agent, for a process's summary. */
interface RoleSummary {
  runtime: string;
  /** Where the choice comes from when not from this scope, or why it does not run. */
  source: string | null;
  /** The command a headless runtime starts, or the harness herdr starts. */
  detail: string | null;
  /** Whose the detail is, when it is not this scope's own. */
  detailNote: string | null;
}

/** Where a role's agent runs as the draft has it: its own choice, else the inherited, else herdr. */
function summarize(
  role: SessionRole,
  draft: Draft,
  inherited: ProcessAgents | null,
  projectHarness: string | null,
  herdrEnabled: boolean,
  runtimes: Catalog,
): RoleSummary {
  const own = toChoice(draft.runtime[role]);
  const fromAll = inherited?.runtime?.[role] ?? null;
  const choice = own ?? fromAll;
  const source = own !== null ? null : fromAll !== null ? "from all projects" : "default";
  if (choice && (isInactive(choice.kind, runtimes) || choice.kind.startsWith("plugin/"))) {
    return {
      runtime: runtimeName(choice.kind, runtimes),
      source,
      detail: null,
      detailNote: isInactive(choice.kind, runtimes) ? "Plugin inactive. Copy the prompt." : null,
    };
  }
  if (choice?.kind === "t3") {
    const selection = choice.modelSelection;
    return {
      runtime: RUNTIME_SHORT.t3,
      source,
      detail: selection
        ? [selection.instanceId, selection.model].filter(Boolean).join(" / ")
        : null,
      detailNote: selection ? "supervised" : "supervised, project default",
    };
  }
  const command = choice === null ? null : runtimeCommand(choice);
  if (choice !== null && command !== null) {
    return {
      runtime: choice.kind === "pi" ? RUNTIME_SHORT.pi : RUNTIME_SHORT.acp,
      source,
      detail: command,
      detailNote: choice.command === undefined ? "default command" : null,
    };
  }
  if (!herdrEnabled && !(runtimes && choice?.kind === "herdr")) {
    return {
      runtime: "Copy the prompt",
      source: choice === null ? source : "herdr is off",
      detail: null,
      detailNote: null,
    };
  }
  const harness = draft.harness[role].trim();
  const fromAllHarness = inherited?.harness?.[role];
  if (harness !== "") {
    return { runtime: RUNTIME_SHORT.herdr, source, detail: harness, detailNote: null };
  }
  if (fromAllHarness !== undefined) {
    return {
      runtime: RUNTIME_SHORT.herdr,
      source,
      detail: fromAllHarness,
      detailNote: "harness from all projects",
    };
  }
  return projectHarness === null
    ? { runtime: RUNTIME_SHORT.herdr, source, detail: null, detailNote: "each project’s harness" }
    : {
        runtime: RUNTIME_SHORT.herdr,
        source,
        detail: projectHarness,
        detailNote: "project’s harness",
      };
}

function ProcessEditor({
  process,
  saved,
  inherited,
  projectHarness,
  herdrEnabled,
  runtimes,
  open,
  onOpenChange,
  toggleRef,
  markDirty,
  onSave,
}: {
  process: ProcessView;
  /** The values of this scope. */
  saved: ProcessAgents | null;
  /** The values for all projects, which a project's empty fields take; null for all projects. */
  inherited: ProcessAgents | null;
  /** The project's harness, which an empty role field falls back to; null for all projects. */
  projectHarness: string | null;
  herdrEnabled: boolean;
  runtimes: Catalog;
  /** The editor shows; folded, only the summary does and the draft is kept. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  toggleRef: (element: HTMLButtonElement | null) => void;
  markDirty: MarkDirty;
  onSave: (entry: ProcessAgents | null) => void | Promise<void>;
}) {
  const titleId = useId();
  const bodyId = useId();
  const agentStages = process.stages.filter((stage) => stage.driver === "agent");
  const roles = SESSION_ROLES.filter((role) => agentStages.some((stage) => stage.role === role));
  // The saved values are the baseline. When they change elsewhere while nothing is edited, the
  // draft follows them; an edited draft stays and compares against them.
  const baseline = toDraft(saved, agentStages);
  const server = canonical(baseline);
  const [draft, setDraft] = useState(baseline);
  const [seen, setSeen] = useState(server);
  if (seen !== server) {
    setSeen(server);
    if (canonical(draft) === seen) setDraft(baseline);
  }
  const [nextKey, setNextKey] = useState(1000);
  const [problems, setProblems] = useState<string[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = canonical(draft) !== server;
  const guidance = draft.guidance.trim();
  const effectiveGuidance = guidance === "" ? inherited?.guidance : guidance;
  const stageTitle = (id: string) => process.stages.find((stage) => stage.id === id)?.title ?? id;

  useEffect(() => {
    markDirty(process.ref, dirty);
    return () => {
      markDirty(process.ref, false);
    };
  }, [markDirty, process.ref, dirty]);

  function setRows(stage: string, rows: HintDraft[]) {
    setDraft({ ...draft, stages: { ...draft.stages, [stage]: rows } });
    setStatus("");
  }

  function addRow(stage: string, row: Omit<HintDraft, "key">) {
    setRows(stage, [...(draft.stages[stage] ?? []), { key: nextKey, ...row }]);
    setNextKey(nextKey + 1);
  }

  function save() {
    const result = parseDraft(draft, stageTitle, runtimes, saved);
    if ("problems" in result) {
      setProblems(result.problems);
      return;
    }
    setProblems([]);
    setFailure(null);
    setBusy(true);
    Promise.resolve(onSave(result.entry))
      .then(() => {
        setStatus("Saved.");
      })
      .catch((reason: unknown) => {
        setFailure(errorMessage(reason));
      })
      .finally(() => {
        setBusy(false);
      });
  }

  return (
    <li className={styles.process} data-open={open && roles.length > 0 ? "" : undefined}>
      <section aria-labelledby={titleId}>
        <div className={styles.processHead}>
          <div className={styles.processName}>
            <h3 id={titleId} className={styles.processTitle}>
              {process.title}
            </h3>
            <span className={cx("mono", styles.processRef)}>{process.ref}</span>
          </div>
          {roles.length === 0 ? (
            <p className={cx(styles.summary, styles.quiet)}>No agent works in this process.</p>
          ) : (
            <>
              <dl className={styles.summary}>
                {roles.map((role) => {
                  const summary = summarize(
                    role,
                    draft,
                    inherited,
                    projectHarness,
                    herdrEnabled,
                    runtimes,
                  );
                  return (
                    <div key={role} className={styles.summaryRow}>
                      <dt>{ROLE_TITLES[role]}</dt>
                      <dd>
                        <span className={styles.summaryLine}>
                          <span className={styles.summaryRuntime}>{summary.runtime}</span>
                          {summary.source === null ? null : (
                            <span className="t-meta">{summary.source}</span>
                          )}
                        </span>
                        {summary.detail === null && summary.detailNote === null ? null : (
                          <span className={styles.summaryLine}>
                            {summary.detail === null ? null : (
                              <span className={cx("mono", styles.summaryDetail)}>
                                {summary.detail}
                              </span>
                            )}
                            {summary.detailNote === null ? null : (
                              <span className="t-meta">{summary.detailNote}</span>
                            )}
                          </span>
                        )}
                      </dd>
                    </div>
                  );
                })}
                {!open && effectiveGuidance ? (
                  <div className={styles.summaryRow}>
                    <dt>Preferences</dt>
                    <dd>
                      <span className={styles.guidanceSummary}>{effectiveGuidance}</span>
                      {guidance === "" ? <span className="t-meta">from all projects</span> : null}
                    </dd>
                  </div>
                ) : null}
              </dl>
              <div className={styles.processActions}>
                <button
                  ref={toggleRef}
                  type="button"
                  className={textButtonClassName}
                  aria-expanded={open}
                  aria-controls={bodyId}
                  aria-label={`${open ? "Close" : "Edit"} ${process.title}`}
                  onClick={() => {
                    onOpenChange(!open);
                  }}
                >
                  {open ? "Close" : "Edit"}
                </button>
                {dirty ? <span className={styles.unsaved}>Unsaved changes</span> : null}
              </div>
            </>
          )}
        </div>

        {roles.length === 0 ? null : (
          <div id={bodyId} className={styles.body} hidden={!open}>
            <Field
              label="Working preferences"
              hint={
                <>
                  {inherited === null
                    ? "Agents receive this when they start or resume work. Each project can set its own preferences."
                    : "These preferences replace the default for this project. Clear the field to inherit it again."}{" "}
                  Task scope and approvals still apply.{" "}
                  <span className={styles.guidanceCount}>
                    {draft.guidance.length} / {MAX_AGENT_GUIDANCE} characters
                  </span>
                  {open && inherited?.guidance ? (
                    <span className={styles.defaultGuidance}>
                      <strong>
                        {guidance
                          ? "Default for all projects"
                          : "Using the default for all projects"}
                      </strong>
                      <span>{inherited.guidance}</span>
                    </span>
                  ) : null}
                </>
              }
            >
              {(control) => (
                <Textarea
                  {...control}
                  className={styles.guidance}
                  rows={3}
                  maxLength={MAX_AGENT_GUIDANCE}
                  placeholder="Show two options and ask in German before changing a public API."
                  value={draft.guidance}
                  onChange={(event) => {
                    setDraft({ ...draft, guidance: event.target.value });
                    setStatus("");
                  }}
                />
              )}
            </Field>
            <div className={styles.roles}>
              {roles.map((role) => (
                <RoleEditor
                  key={role}
                  role={role}
                  harness={draft.harness[role]}
                  runtime={draft.runtime[role]}
                  inherited={inherited}
                  projectHarness={projectHarness}
                  herdrEnabled={herdrEnabled}
                  runtimes={runtimes}
                  onHarnessChange={(harness) => {
                    setDraft({ ...draft, harness: { ...draft.harness, [role]: harness } });
                    setStatus("");
                  }}
                  onRuntimeChange={(runtime) => {
                    setDraft({ ...draft, runtime: { ...draft.runtime, [role]: runtime } });
                    setStatus("");
                  }}
                />
              ))}
            </div>

            <ol className={styles.track} aria-label={`Stages of ${process.title}`}>
              {process.stages.map((stage) => (
                <li key={stage.id} className={styles.stage} data-driver={stage.driver ?? "end"}>
                  <span className={styles.node} aria-hidden="true" />
                  <p className={styles.stageHead}>
                    <span className={styles.stageTitle}>{stage.title}</span>
                    <span className={styles.who}>{whoWorks(stage)}</span>
                    {stage.driver === "agent" && stage.skill !== null ? (
                      <span className={cx("mono", styles.skill)}>{stage.skill}</span>
                    ) : null}
                  </p>
                  {stage.driver === "agent" ? (
                    <StageModels
                      stage={stage}
                      rows={draft.stages[stage.id] ?? []}
                      inherited={inherited?.stages?.[stage.id] ?? {}}
                      onRowsChange={(rows) => {
                        setRows(stage.id, rows);
                      }}
                      onAdd={(row) => {
                        addRow(stage.id, row);
                      }}
                    />
                  ) : null}
                </li>
              ))}
            </ol>

            <ActionError message={problems.length === 0 ? failure : problems.join("\n")} />
            <div className={styles.saveRow}>
              <Button disabled={busy || !dirty} onClick={save}>
                Save {process.title}
              </Button>
              {dirty ? (
                <TextButton
                  disabled={busy}
                  onClick={() => {
                    setDraft(baseline);
                    setProblems([]);
                  }}
                >
                  Discard changes
                </TextButton>
              ) : null}
              <span className="t-meta" role="status">
                {dirty ? "Unsaved changes." : status}
              </span>
            </div>
          </div>
        )}
      </section>
    </li>
  );
}

function whoWorks(stage: StageView): string {
  if (stage.driver === "agent") return `${ROLE_TITLES[stage.role ?? "worker"]} agent`;
  if (stage.driver === "human") return "You";
  if (stage.driver === "system") return "fctry";
  return "End";
}

/** The models one agent stage asks for: editable rows, then those set for all projects. */
function StageModels({
  stage,
  rows,
  inherited,
  onRowsChange,
  onAdd,
}: {
  stage: StageView;
  rows: readonly HintDraft[];
  inherited: Readonly<Record<string, ModelHint>>;
  onRowsChange: (rows: HintDraft[]) => void;
  onAdd: (row: Omit<HintDraft, "key">) => void;
}) {
  const headId = useId();
  const own = new Set(rows.map((row) => row.program.trim()));
  const fromAll = Object.entries(inherited).filter(([program]) => !own.has(program));
  const update = (key: number, patch: Partial<HintDraft>) => {
    onRowsChange(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const empty = rows.length === 0 && fromAll.length === 0;
  return (
    <div className={empty ? styles.modelsEmpty : styles.models}>
      {empty ? null : (
        <div className={styles.grid} role="group" aria-labelledby={headId}>
          <span id={headId} className="visually-hidden">
            Models for {stage.title}
          </span>
          <span className={styles.colHead} aria-hidden="true">
            Harness
          </span>
          <span className={styles.colHead} aria-hidden="true">
            Model
          </span>
          <span className={styles.colHead} aria-hidden="true">
            Effort
          </span>
          <span className={styles.colHead} aria-hidden="true" />
          {rows.map((row, index) => {
            const name = `${stage.title}, model ${String(index + 1)}`;
            return (
              <div key={row.key} className={styles.row}>
                <span className={cx(styles.cell, styles.cellHarness)}>
                  <span className={styles.cellLabel} aria-hidden="true">
                    Harness
                  </span>
                  <Input
                    machine
                    aria-label={`Harness of ${name}`}
                    list="fctry-agent-kinds"
                    spellCheck={false}
                    autoComplete="off"
                    value={row.program}
                    onChange={(event) => {
                      update(row.key, { program: event.currentTarget.value });
                    }}
                  />
                </span>
                <span className={cx(styles.cell, styles.cellModel)}>
                  <span className={styles.cellLabel} aria-hidden="true">
                    Model
                  </span>
                  <Input
                    machine
                    aria-label={`Model of ${name}`}
                    spellCheck={false}
                    autoComplete="off"
                    value={row.model}
                    onChange={(event) => {
                      update(row.key, { model: event.currentTarget.value });
                    }}
                  />
                </span>
                <span className={cx(styles.cell, styles.cellEffort)}>
                  <span className={styles.cellLabel} aria-hidden="true">
                    Effort
                  </span>
                  <Input
                    machine
                    aria-label={`Effort of ${name}`}
                    list="fctry-efforts"
                    spellCheck={false}
                    autoComplete="off"
                    value={row.effort}
                    onChange={(event) => {
                      update(row.key, { effort: event.currentTarget.value });
                    }}
                  />
                </span>
                <span className={cx(styles.cell, styles.cellAction)}>
                  <TextButton
                    aria-label={`Remove ${name}`}
                    onClick={() => {
                      onRowsChange(rows.filter((other) => other.key !== row.key));
                    }}
                  >
                    Remove
                  </TextButton>
                </span>
              </div>
            );
          })}
          {/* A row set for all projects names where it comes from in its own first cell, so the
              note and its Override stay with the row on every width. */}
          {fromAll.map(([program, hint]) => (
            <div
              key={program}
              role="group"
              aria-label={`${program} in ${stage.title}, from all projects`}
              className={cx(styles.row, styles.inherited)}
            >
              <span className={cx(styles.cell, styles.cellHarness)}>
                <span className={styles.cellLabel} aria-hidden="true">
                  Harness
                </span>
                <span className={cx("mono", styles.value)}>{program}</span>
                <span className={styles.from}>From all projects</span>
              </span>
              <span className={cx(styles.cell, styles.cellModel)}>
                <span className={styles.cellLabel} aria-hidden="true">
                  Model
                </span>
                <span className={hint.model === undefined ? "t-meta" : cx("mono", styles.value)}>
                  {hint.model ?? "own model"}
                </span>
              </span>
              <span className={cx(styles.cell, styles.cellEffort)}>
                <span className={styles.cellLabel} aria-hidden="true">
                  Effort
                </span>
                <span className={hint.effort === undefined ? "t-meta" : cx("mono", styles.value)}>
                  {hint.effort ?? "own effort"}
                </span>
              </span>
              <span className={cx(styles.cell, styles.cellAction)}>
                <TextButton
                  aria-label={`Override ${program} for ${stage.title}`}
                  onClick={() => {
                    onAdd({ program, model: hint.model ?? "", effort: hint.effort ?? "" });
                  }}
                >
                  Override
                </TextButton>
              </span>
            </div>
          ))}
        </div>
      )}
      <div>
        <TextButton
          aria-label={`Ask for a model in ${stage.title}`}
          onClick={() => {
            onAdd({ program: "", model: "", effort: "" });
          }}
        >
          Ask for a model
        </TextButton>
      </div>
    </div>
  );
}

/**
 * One role of a process: where its agent runs first, then what that runtime starts. A headless
 * runtime of this scope takes a command; herdr, and copying the prompt until herdr is on, take
 * the role's harness. A field the runtime does not use keeps its value, so switching back
 * restores it.
 */
function RoleEditor({
  role,
  harness,
  runtime,
  inherited,
  projectHarness,
  herdrEnabled,
  runtimes,
  onHarnessChange,
  onRuntimeChange,
}: {
  role: SessionRole;
  harness: string;
  runtime: RuntimeDraft;
  /** The values for all projects, which a project's empty fields take; null for all projects. */
  inherited: ProcessAgents | null;
  projectHarness: string | null;
  herdrEnabled: boolean;
  runtimes: Catalog;
  onHarnessChange: (harness: string) => void;
  onRuntimeChange: (runtime: RuntimeDraft) => void;
}) {
  const title = ROLE_TITLES[role];
  const fromAll = inherited?.runtime?.[role] ?? null;
  // An empty choice takes the one for all projects, else herdr or copying the prompt.
  const kind = runtime.kind === "" ? (fromAll?.kind ?? null) : runtime.kind;
  const harnessUsed = runtimes
    ? !isInactive("herdr", runtimes) && (kind === "herdr" || (kind === null && herdrEnabled))
    : kind === null || kind === "herdr";
  return (
    <div className={styles.role}>
      <RoleRuntime
        role={role}
        draft={runtime}
        inherited={fromAll}
        forProject={inherited !== null}
        herdrEnabled={herdrEnabled}
        runtimes={runtimes}
        onChange={onRuntimeChange}
      />
      {harnessUsed ? (
        <RoleHarness
          role={role}
          value={harness}
          fromAll={inherited?.harness?.[role] ?? null}
          projectHarness={projectHarness}
          onChange={onHarnessChange}
        />
      ) : harness.trim() === "" ? null : (
        <p className={styles.kept}>
          <span>
            The {title.toLowerCase()} harness <span className="mono">{harness.trim()}</span> stays
            saved for when herdr runs this role.
          </span>
          <TextButton
            aria-label={`Clear ${title} harness`}
            onClick={() => {
              onHarnessChange("");
            }}
          >
            Clear
          </TextButton>
        </p>
      )}
    </div>
  );
}

/** The harness herdr starts for a role, with what an empty field falls back to. */
function RoleHarness({
  role,
  value,
  fromAll,
  projectHarness,
  onChange,
}: {
  role: SessionRole;
  value: string;
  /** The role's harness for all projects; null without one or for all projects. */
  fromAll: string | null;
  projectHarness: string | null;
  onChange: (value: string) => void;
}) {
  const fallback = fromAll ?? projectHarness;
  const whose = fromAll === null ? ", the project’s harness" : ", set for all projects";
  const own = value.trim() !== "";
  let hint: ReactNode;
  if (fallback === null) {
    hint = own
      ? "herdr starts this harness in every project that sets none for the role."
      : "Empty: herdr starts each project’s harness.";
  } else if (own) {
    hint = (
      <>
        herdr starts this instead of <span className="mono">{fallback}</span>
        {whose}.
      </>
    );
  } else {
    hint = (
      <>
        Empty: herdr starts <span className="mono">{fallback}</span>
        {whose}.
      </>
    );
  }
  return (
    <Field label={`${ROLE_TITLES[role]} harness`} hint={hint}>
      {(control) => (
        <Input
          {...control}
          machine
          className={styles.example}
          list="fctry-agent-kinds"
          spellCheck={false}
          autoComplete="off"
          placeholder={fallback ?? undefined}
          value={value}
          onChange={(event) => {
            onChange(event.currentTarget.value);
          }}
        />
      )}
    </Field>
  );
}

/** Where one role's agent runs, and the command of a headless runtime. */
function RoleRuntime({
  role,
  draft,
  inherited,
  forProject,
  herdrEnabled,
  runtimes,
  onChange,
}: {
  role: SessionRole;
  draft: RuntimeDraft;
  /** The choice for all projects, which a project's empty choice takes; null without one. */
  inherited: RuntimeChoice | null;
  forProject: boolean;
  herdrEnabled: boolean;
  runtimes: Catalog;
  onChange: (draft: RuntimeDraft) => void;
}) {
  const title = ROLE_TITLES[role];
  const chosen = draft.kind === "" ? inherited : toChoice(draft);
  const runs: RuntimeChoice = chosen ?? { kind: "herdr" };
  const command = runtimeCommand(runs);
  // An empty choice takes the one for all projects, else herdr while it is on, else copying.
  const fallback = inherited?.kind ?? (herdrEnabled ? "herdr" : null);
  const choices: AgentRuntimeId[] = runtimes
    ? ["acp", "pi", ...runtimes.filter((entry) => entry.enabled).map((entry) => entry.id)]
    : ["herdr", "acp", "pi", "t3"];
  if (draft.kind && !choices.includes(draft.kind)) choices.push(draft.kind);
  const titleOf = (kind: AgentRuntimeId) => {
    const name = RUNTIME_TITLES[kind] ?? runtimeName(kind, runtimes);
    if (isInactive(kind, runtimes)) return `${name} (plugin inactive)`;
    return !runtimes && kind === "herdr" && !herdrEnabled
      ? `${name} (off, copies the prompt)`
      : name;
  };
  const empty = `${forProject ? "As for all projects" : "Default"}: ${
    fallback === null ? "copy the prompt" : titleOf(fallback)
  }`;
  const plugin = runtimes?.find((entry) => entry.id === runs.kind);
  const retired = retiredOptions(draft, plugin);
  const inactive = chosen && isInactive(chosen.kind, runtimes);
  let hint: ReactNode;
  if (inactive) {
    hint = (
      <>
        This runtime is inactive. Start agent shows a prompt to copy.{" "}
        <AppLink href={plugin ? pluginHref(plugin.pluginId) : "/plugins"}>
          {plugin ? `Review ${plugin.name} plugin` : "Browse plugins"}
        </AppLink>
      </>
    );
  } else if (runs.kind === "t3") {
    hint =
      draft.kind === "" ? (
        "Inherits the T3 Code setup for all projects."
      ) : (
        <>
          Starts a supervised thread in the task’s workspace.{" "}
          <a href="#t3-connection">Check the connection</a>
        </>
      );
  } else if (command !== null) {
    hint =
      draft.kind === "" ? (
        inherited?.command === undefined ? (
          <>
            Inherits the default command <span className="mono">{command}</span> from all projects.
          </>
        ) : (
          <>
            Inherits <span className="mono">{command}</span> from all projects.
          </>
        )
      ) : (
        "Follow output and answer requests on the Agents page."
      );
  } else if (plugin && runs.kind.startsWith("plugin/")) {
    hint =
      draft.kind === ""
        ? `Inherits the ${plugin.name} setup for all projects.`
        : plugin.fields.length > 0
          ? "Role settings are saved as plain text. Keep credentials in the plugin’s secret settings."
          : "Follow output and answer requests on the Agents page.";
  } else if (herdrEnabled || (runtimes && chosen?.kind === "herdr")) {
    hint = "Starts the harness in a herdr terminal you can focus.";
  } else if (runtimes) {
    hint = "Start agent shows the prompt and working directory to copy.";
  } else if (chosen === null) {
    hint = "While herdr is off, Start agent shows the prompt and working directory to copy.";
  } else {
    hint = "herdr is off in General. Start agent shows a prompt to copy until you turn it on.";
  }
  const headless = draft.kind === "acp" || draft.kind === "pi" ? draft.kind : null;
  return (
    <>
      <Field label={`${title} runs in`} hint={hint}>
        {(control) => (
          <Select
            {...control}
            value={draft.kind}
            onChange={(event) => {
              const kind = agentRuntimeIdSchema.safeParse(event.currentTarget.value);
              onChange({ ...draft, kind: kind.success ? kind.data : "" });
            }}
          >
            <option value="">{empty}</option>
            {choices.map((kind) => (
              <option key={kind} value={kind} disabled={isInactive(kind, runtimes)}>
                {titleOf(kind)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {retired.length ? (
        <p className="t-meta">
          {plugin?.name} no longer uses <span className="mono">{retired.join(", ")}</span>.{" "}
          <TextButton
            onClick={() => {
              const values = Object.fromEntries(
                Object.entries(draft.options[draft.kind] ?? {}).filter(
                  ([key]) => !retired.includes(key),
                ),
              );
              onChange({ ...draft, options: { ...draft.options, [draft.kind]: values } });
            }}
          >
            Remove unused options
          </TextButton>
        </p>
      ) : null}
      {plugin?.enabled && draft.kind.startsWith("plugin/")
        ? plugin.fields.map((field) => (
            <Field
              key={field.key}
              label={`${title} ${field.label}`}
              hint={[field.required ? "Required." : "Optional.", field.help]
                .filter(Boolean)
                .join(" ")}
            >
              {(control) => (
                <Input
                  {...control}
                  placeholder={field.placeholder}
                  required={field.required}
                  maxLength={2000}
                  autoComplete="off"
                  value={draft.options[draft.kind]?.[field.key] ?? ""}
                  onChange={(event) => {
                    const values = {
                      ...draft.options[draft.kind],
                      [field.key]: event.currentTarget.value,
                    };
                    onChange({ ...draft, options: { ...draft.options, [draft.kind]: values } });
                  }}
                />
              )}
            </Field>
          ))
        : null}
      {draft.kind === "t3" && !inactive ? (
        <Disclosure
          summary={
            draft.instanceId.trim() || draft.model.trim()
              ? "Edit provider and model"
              : "Choose a provider and model"
          }
        >
          <div className={styles.modelChoice}>
            <p className="t-meta">
              Leave both empty to use the T3 Code project default.{" "}
              <a href="#t3-connection">Check projects and models</a> for suggestions.
            </p>
            <Field label={`${title} provider ID`}>
              {(control) => (
                <Input
                  {...control}
                  machine
                  list="fctry-t3-providers"
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.instanceId}
                  onChange={(event) => {
                    onChange({ ...draft, instanceId: event.currentTarget.value });
                  }}
                />
              )}
            </Field>
            <Field label={`${title} model`}>
              {(control) => (
                <Input
                  {...control}
                  machine
                  list={`fctry-t3-models-${encodeURIComponent(draft.instanceId.trim())}`}
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.model}
                  onChange={(event) => {
                    onChange({ ...draft, model: event.currentTarget.value });
                  }}
                />
              )}
            </Field>
          </div>
        </Disclosure>
      ) : null}
      {headless === null ? null : (
        <Field
          label={`${title} command`}
          hint={
            draft.command.trim() === "" ? (
              <>
                Empty runs the default command,{" "}
                <span className="mono">{DEFAULT_RUNTIME_COMMANDS[headless]}</span>. Quote arguments
                as in a shell.
              </>
            ) : (
              <>
                Runs instead of the default{" "}
                <span className="mono">{DEFAULT_RUNTIME_COMMANDS[headless]}</span>. Quote arguments
                as in a shell.
              </>
            )
          }
        >
          {(control) => (
            <Input
              {...control}
              machine
              className={styles.example}
              spellCheck={false}
              autoComplete="off"
              placeholder={DEFAULT_RUNTIME_COMMANDS[headless]}
              value={draft.command}
              onChange={(event) => {
                onChange({ ...draft, command: event.currentTarget.value });
              }}
            />
          )}
        </Field>
      )}
    </>
  );
}

/** The limits as one sentence each, for a project, which shares those of all projects. */
function limitsSentence({ maxConcurrentAgents, maxRetries, autoLaunch }: Scheduler): string {
  return [
    maxConcurrentAgents === 1
      ? "One agent works at a time."
      : `Up to ${String(maxConcurrentAgents)} agents work at a time.`,
    maxRetries === 0
      ? "A failed automatic start is not retried."
      : `A failed automatic start is retried up to ${String(maxRetries)} time${maxRetries === 1 ? "" : "s"}.`,
    autoLaunch
      ? "New ready tasks get an agent on their own."
      : "New ready tasks wait for you to start them.",
  ].join(" ");
}

/** The limits of the agents fctry runs: editable for all projects, a summary for a project. */
function LimitsSection({
  scheduler,
  onSave,
  markDirty,
}: {
  scheduler: Scheduler;
  onSave: ((patch: SchedulerPatch) => void | Promise<void>) | undefined;
  markDirty: MarkDirty;
}) {
  return (
    <AdminSection
      title="Limits"
      note={
        onSave === undefined
          ? "Shared by every project; change them for all projects."
          : "For all projects at once."
      }
    >
      {onSave === undefined ? (
        <p className={styles.quiet}>{limitsSentence(scheduler)}</p>
      ) : (
        <LimitsEditor scheduler={scheduler} onSave={onSave} markDirty={markDirty} />
      )}
    </AdminSection>
  );
}

interface LimitsDraft {
  maxConcurrentAgents: string;
  maxRetries: string;
  autoLaunch: boolean;
}

function toLimitsDraft(scheduler: Scheduler): LimitsDraft {
  return {
    maxConcurrentAgents: String(scheduler.maxConcurrentAgents),
    maxRetries: String(scheduler.maxRetries),
    autoLaunch: scheduler.autoLaunch,
  };
}

/** A count as typed: blank is no number, so it fails as one. */
function count(text: string): number {
  return text.trim() === "" ? Number.NaN : Number(text);
}

function LimitsEditor({
  scheduler,
  onSave,
  markDirty,
}: {
  scheduler: Scheduler;
  onSave: (patch: SchedulerPatch) => void | Promise<void>;
  markDirty: MarkDirty;
}) {
  // As in a process: an unedited draft follows the saved limits, an edited one stays.
  const baseline = toLimitsDraft(scheduler);
  const server = JSON.stringify(baseline);
  const [draft, setDraft] = useState(baseline);
  const [seen, setSeen] = useState(server);
  if (seen !== server) {
    setSeen(server);
    if (JSON.stringify(draft) === seen) setDraft(baseline);
  }
  const [errors, setErrors] = useState<Partial<Record<keyof LimitsDraft, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(draft) !== server;
  const defaults = toLimitsDraft(SCHEDULER_DEFAULTS);

  useEffect(() => {
    markDirty(LIMITS, dirty);
    return () => {
      markDirty(LIMITS, false);
    };
  }, [markDirty, dirty]);

  function change(patch: Partial<LimitsDraft>) {
    setDraft({ ...draft, ...patch });
    setStatus("");
  }

  function save() {
    const parsed = schedulerPatchSchema.safeParse({
      maxConcurrentAgents: count(draft.maxConcurrentAgents),
      maxRetries: count(draft.maxRetries),
      autoLaunch: draft.autoLaunch,
    });
    if (!parsed.success) {
      setErrors(
        Object.fromEntries(
          parsed.error.issues.map((issue) => [String(issue.path[0]), `${issue.message}.`]),
        ),
      );
      return;
    }
    setErrors({});
    setFailure(null);
    setBusy(true);
    Promise.resolve(onSave(parsed.data))
      .then(() => {
        setStatus("Saved.");
      })
      .catch((reason: unknown) => {
        setFailure(errorMessage(reason));
      })
      .finally(() => {
        setBusy(false);
      });
  }

  return (
    <>
      <div className={styles.limits}>
        <Field
          label="Agents at once"
          hint={`Across all projects, 1 to ${String(MAX_CONCURRENT_AGENTS)}. Agents starting, working, waiting for your approval or pausing count; idle ones do not.`}
          {...(errors.maxConcurrentAgents === undefined
            ? {}
            : { error: errors.maxConcurrentAgents })}
        >
          {(control) => (
            <Input
              {...control}
              className={styles.count}
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_CONCURRENT_AGENTS}
              step={1}
              value={draft.maxConcurrentAgents}
              onChange={(event) => {
                change({ maxConcurrentAgents: event.currentTarget.value });
              }}
            />
          )}
        </Field>
        <Field
          label="Retries after a failure"
          hint={`How often fctry retries a local start, 0 to ${String(MAX_AGENT_RETRIES)}. T3 Code launches and interrupted work are never replayed.`}
          {...(errors.maxRetries === undefined ? {} : { error: errors.maxRetries })}
        >
          {(control) => (
            <Input
              {...control}
              className={styles.count}
              type="number"
              inputMode="numeric"
              min={0}
              max={MAX_AGENT_RETRIES}
              step={1}
              value={draft.maxRetries}
              onChange={(event) => {
                change({ maxRetries: event.currentTarget.value });
              }}
            />
          )}
        </Field>
      </div>
      <Checkbox
        label="Start agents for new ready tasks"
        hint="New Ready tasks with a valid spec can use your tools and accounts without another click. Project review and return settings still apply."
        checked={draft.autoLaunch}
        onChange={(event) => {
          change({ autoLaunch: event.currentTarget.checked });
        }}
      />
      <ActionError message={failure} />
      <div className={styles.saveRow}>
        <Button disabled={busy || !dirty} onClick={save}>
          Save limits
        </Button>
        {dirty ? (
          <TextButton
            disabled={busy}
            onClick={() => {
              setDraft(baseline);
              setErrors({});
            }}
          >
            Discard changes
          </TextButton>
        ) : null}
        {JSON.stringify(draft) === JSON.stringify(defaults) ? null : (
          <TextButton
            disabled={busy}
            onClick={() => {
              change(defaults);
              setErrors({});
            }}
          >
            Restore defaults
          </TextButton>
        )}
        <span className="t-meta" role="status">
          {dirty ? "Unsaved changes." : status}
        </span>
      </div>
    </>
  );
}
