import {
  HERDR_AGENT_KINDS,
  SESSION_ROLES,
  processAgentsSchema,
  type AgentsView,
  type ModelHint,
  type ProcessAgents,
  type SessionRole,
} from "@fctry/core";
import { useId, useState, type ReactNode } from "react";
import { cx, Field, Input, TextButton } from "../../components/index.ts";
import { ActionError, AdminPage, AdminSection, errorMessage } from "./AdminLayout.tsx";
import styles from "./AgentsPage.module.css";

/** Effort levels the harnesses know, offered as suggestions; any word is accepted. */
export const EFFORT_SUGGESTIONS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

const ROLE_TITLES: Record<SessionRole, string> = { worker: "Worker", reviewer: "Reviewer" };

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
}

/**
 * Settings, Agents: per process, the command each role's agent starts with and the model each
 * agent stage asks for, for all projects or for the project chosen in the sidebar.
 */
export function AgentsPage({ view, onSave, onShowAll, nav }: AgentsPageProps) {
  const { project } = view;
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
      <p className={styles.lead}>
        fctry starts an agent with the launcher&apos;s harness, else the harness of its role below,
        else the project&apos;s. A model asked for by a stage reaches the agent in its brief: an
        agent that can start a subagent on that model works the stage there, any other works it on
        its own model.
      </p>
      {view.processes.map((process) => (
        <ProcessEditor
          key={`${project?.id ?? ""}:${process.ref}`}
          process={process}
          saved={(project === null ? view.defaults : view.overrides)?.[process.ref] ?? null}
          inherited={project === null ? null : (view.defaults[process.ref] ?? {})}
          projectHarness={project?.harness ?? null}
          onSave={(entry) => onSave(process.ref, entry)}
        />
      ))}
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

interface Draft {
  harness: Record<SessionRole, string>;
  stages: Record<string, HintDraft[]>;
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
    harness: {
      worker: entry?.harness?.worker ?? "",
      reviewer: entry?.harness?.reviewer ?? "",
    },
    stages,
  };
}

/** What the draft saves, without row keys, for comparing two drafts. */
function canonical(draft: Draft): string {
  return JSON.stringify({
    harness: SESSION_ROLES.map((role) => draft.harness[role].trim()),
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
): { entry: ProcessAgents | null } | { problems: string[] } {
  const problems: string[] = [];
  const entry: ProcessAgents = {};
  for (const role of SESSION_ROLES) {
    const harness = draft.harness[role].trim();
    if (harness !== "") entry.harness = { ...entry.harness, [role]: harness };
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
        if (group === "harness") {
          return `${ROLE_TITLES[key as SessionRole]} harness: ${issue.message}.`;
        }
        return `${stageTitle(key ?? "")}, ${program ?? "model"}: ${issue.message}.`;
      }),
    };
  }
  return { entry: Object.keys(entry).length === 0 ? null : entry };
}

function ProcessEditor({
  process,
  saved,
  inherited,
  projectHarness,
  onSave,
}: {
  process: ProcessView;
  /** The values of this scope. */
  saved: ProcessAgents | null;
  /** The values for all projects, which a project's empty fields take; null for all projects. */
  inherited: ProcessAgents | null;
  /** The project's harness, which an empty role field falls back to; null for all projects. */
  projectHarness: string | null;
  onSave: (entry: ProcessAgents | null) => void | Promise<void>;
}) {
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
  const stageTitle = (id: string) => process.stages.find((stage) => stage.id === id)?.title ?? id;

  function setRows(stage: string, rows: HintDraft[]) {
    setDraft({ ...draft, stages: { ...draft.stages, [stage]: rows } });
    setStatus("");
  }

  function addRow(stage: string, row: Omit<HintDraft, "key">) {
    setRows(stage, [...(draft.stages[stage] ?? []), { key: nextKey, ...row }]);
    setNextKey(nextKey + 1);
  }

  function save() {
    const result = parseDraft(draft, stageTitle);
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
    <div className={styles.process}>
      <AdminSection title={process.title} note={<span className="mono">{process.ref}</span>}>
        {agentStages.length === 0 ? (
          <p className={styles.quiet}>No agent works in this process.</p>
        ) : (
          <>
            <div className={styles.roles}>
              {roles.map((role) => {
                const fromAll = inherited?.harness?.[role];
                const fallback = fromAll ?? projectHarness;
                return (
                  <Field
                    key={role}
                    label={`${ROLE_TITLES[role]} harness`}
                    hint={
                      fallback === null ? (
                        "Empty starts the project's harness."
                      ) : (
                        <>
                          Empty starts <span className="mono">{fallback}</span>
                          {fromAll === undefined
                            ? ", the project's harness."
                            : ", set for all projects."}
                        </>
                      )
                    }
                  >
                    {(control) => (
                      <Input
                        {...control}
                        machine
                        list="fctry-agent-kinds"
                        spellCheck={false}
                        autoComplete="off"
                        value={draft.harness[role]}
                        onChange={(event) => {
                          setDraft({
                            ...draft,
                            harness: { ...draft.harness, [role]: event.currentTarget.value },
                          });
                          setStatus("");
                        }}
                      />
                    )}
                  </Field>
                );
              })}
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
              <TextButton disabled={busy || !dirty} onClick={save}>
                Save {process.title}
              </TextButton>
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
          </>
        )}
      </AdminSection>
    </div>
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
                <TextButton
                  aria-label={`Remove ${name}`}
                  onClick={() => {
                    onRowsChange(rows.filter((other) => other.key !== row.key));
                  }}
                >
                  Remove
                </TextButton>
              </div>
            );
          })}
          {fromAll.map(([program, hint]) => (
            <div key={program} className={cx(styles.row, styles.inherited)}>
              <span className="mono">{program}</span>
              <span className={hint.model === undefined ? "t-meta" : "mono"}>
                {hint.model ?? "own model"}
              </span>
              <span className={hint.effort === undefined ? "t-meta" : "mono"}>
                {hint.effort ?? "own effort"}
              </span>
              <span className={styles.inheritedAction}>
                <span className="t-meta">All projects</span>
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
