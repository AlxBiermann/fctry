import {
  HERDR_AGENT_KINDS,
  type GateConfigView,
  type ProjectDefaults,
  type ProjectDefaultsPatch,
  type ProjectSettings,
  type ProjectSettingsPatch,
  type ProjectSummary,
  type TaskStatus,
} from "@fctry/core";
import { useId, useState, type ReactNode, type SyntheticEvent } from "react";
import {
  Button,
  cx,
  Field,
  Input,
  Kv,
  MachinePanel,
  Table,
  TextButton,
} from "../../components/index.ts";
import {
  ActionError,
  AdminPage,
  AdminSection,
  Checkbox,
  CopyBlock,
  errorMessage,
  type CopyText,
} from "../settings/AdminLayout.tsx";
import { ReviewRoundsField } from "../settings/ReviewRoundsField.tsx";
import { Modal } from "../../lib/Modal.tsx";
import { pathProblem, withoutPathPrefix } from "../../lib/paths.ts";
import { ProjectFolderDialog } from "./ProjectFolderDialog.tsx";
import styles from "./ProjectsPage.module.css";

/** The example gate file shown for a repository without one. */
export const EXAMPLE_GATE_FILE = `${JSON.stringify(
  {
    schema: 1,
    budgetSeconds: 600,
    checks: [{ id: "lint", run: "pnpm lint", fix: "pnpm lint --fix", files: ["src/**"] }],
  },
  null,
  2,
)}\n`;

export const NO_GATE_FILE = "No gate configured for this project.";

const STATUS_WORDS: readonly { status: TaskStatus; word: (count: number) => string }[] = [
  { status: "active", word: () => "active" },
  { status: "needs_human", word: (count) => (count === 1 ? "needs you" : "need you") },
  { status: "paused", word: () => "paused" },
  { status: "done", word: () => "done" },
  { status: "cancelled", word: () => "cancelled" },
];

export interface AddProjectInput {
  path: string;
  name?: string;
}

/** What `project.update` may change besides the harness and the settings. */
export interface ProjectPatch {
  name?: string;
  defaultBranch?: string;
}

export interface ProjectsPageProps {
  projects: readonly ProjectSummary[];
  /** `gate.config` per project id; a missing entry is still loading. */
  gateConfigs: Readonly<Record<string, GateConfigView>>;
  /** Runs `project.add`. A rejection shows its message under the form. */
  onAdd: (input: AddProjectInput) => void | Promise<void>;
  /** Runs `project.update` with a settings patch. A rejection shows its message. */
  onSettingsChange: (project: string, patch: ProjectSettingsPatch) => void | Promise<void>;
  /** Runs `project.update` with a harness. A rejection shows its message. */
  onHarnessChange: (project: string, harness: string) => void | Promise<void>;
  /** Runs `project.update` with a new name or default branch. A rejection shows its message. */
  onUpdate: (project: string, patch: ProjectPatch) => void | Promise<void>;
  /** Runs `project.remove`. A rejection, e.g. for open tasks, shows in the dialog. */
  onRemove: (project: string) => void | Promise<void>;
  /** The harness and settings a project gets when it is added: `config.projectDefaults`. */
  defaults: ProjectDefaults;
  defaultReviewRounds: number;
  /** Runs `settings.set` with a `projectDefaults` patch. A rejection shows its message. */
  onDefaultsChange: (patch: ProjectDefaultsPatch) => void | Promise<void>;
  copy?: CopyText;
}

/**
 * Projects: the `Add project` form, the list whose rows open to a project's settings and gate
 * checks, and the settings new projects start with.
 */
export function ProjectsPage({
  projects,
  gateConfigs,
  onAdd,
  onSettingsChange,
  onHarnessChange,
  onUpdate,
  onRemove,
  defaults,
  defaultReviewRounds,
  onDefaultsChange,
  copy,
}: ProjectsPageProps) {
  const [adding, setAdding] = useState(projects.length === 0);
  const formOpen = adding || projects.length === 0;

  return (
    <AdminPage
      title="Projects"
      summary={`${String(projects.length)} ${projects.length === 1 ? "project" : "projects"}.`}
      actions={
        formOpen ? undefined : (
          <Button
            onClick={() => {
              setAdding(true);
            }}
          >
            Add project
          </Button>
        )
      }
    >
      {formOpen ? (
        <AddProjectForm
          focus={adding && projects.length > 0}
          onAdd={async (input) => {
            await onAdd(input);
            setAdding(false);
          }}
          onCancel={
            projects.length === 0
              ? undefined
              : () => {
                  setAdding(false);
                }
          }
        />
      ) : null}

      <AdminSection title="All projects">
        {projects.length === 0 ? (
          <p className={styles.empty}>No project yet. Add a git repository by its path.</p>
        ) : (
          <ProjectList
            projects={projects}
            defaultReviewRounds={defaultReviewRounds}
            gateConfigs={gateConfigs}
            onSettingsChange={onSettingsChange}
            onHarnessChange={onHarnessChange}
            onUpdate={onUpdate}
            onRemove={onRemove}
            copy={copy}
          />
        )}
      </AdminSection>

      <AdminSection
        title="Default project settings"
        note="New projects start with these settings; projects already added keep their own."
      >
        <div className={styles.fields}>
          <HarnessField
            key={defaults.harness}
            harness={defaults.harness}
            onSave={(harness) => onDefaultsChange({ harness })}
          />
          <SettingsFields
            label="Default project settings"
            settings={defaults}
            onChange={onDefaultsChange}
          />
        </div>
      </AdminSection>
    </AdminPage>
  );
}

function TaskCounts({ project }: { project: ProjectSummary }) {
  const parts = STATUS_WORDS.filter(({ status }) => project.taskCounts[status] > 0);
  if (parts.length === 0) return <span className={styles.quiet}>no tasks</span>;
  return (
    <span className={styles.counts}>
      {parts.map(({ status, word }) => (
        <span key={status}>
          {project.taskCounts[status]} {word(project.taskCounts[status])}
        </span>
      ))}
    </span>
  );
}

function AddProjectForm({
  focus,
  onAdd,
  onCancel,
}: {
  /** Opened by the `Add project` button, which disappears: focus moves to the path. */
  focus: boolean;
  onAdd: (input: AddProjectInput) => Promise<void>;
  onCancel: (() => void) | undefined;
}) {
  const [path, setPath] = useState("");
  const [browsing, setBrowsing] = useState(false);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleId = useId();

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = path.trim();
    const found = pathProblem(trimmed, "Type the absolute path of a git repository.");
    if (found !== null) {
      setProblem(found);
      return;
    }
    setProblem(undefined);
    setFailure(null);
    setBusy(true);
    try {
      const input: AddProjectInput = { path: trimmed };
      if (name.trim() !== "") input.name = name.trim();
      await onAdd(input);
      setPath("");
      setName("");
    } catch (error) {
      setFailure(withoutPathPrefix(errorMessage(error)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form
        className={styles.form}
        aria-labelledby={titleId}
        noValidate
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <h2 id={titleId} className="t-object">
          Add project
        </h2>
        <div className={styles.formFields}>
          <Field
            label="Path"
            hint="Choose the main checkout of a git repository or enter its absolute path."
            {...(problem === undefined ? {} : { error: problem })}
          >
            {(control) => (
              <div className={styles.pathInput}>
                <Input
                  {...control}
                  machine
                  autoFocus={focus}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="/Users/you/Develop/repo"
                  value={path}
                  onChange={(event) => {
                    setPath(event.currentTarget.value);
                  }}
                />
                <TextButton
                  aria-haspopup="dialog"
                  disabled={busy}
                  onClick={() => {
                    setBrowsing(true);
                  }}
                >
                  Browse
                </TextButton>
              </div>
            )}
          </Field>
          <Field label="Name" hint="Optional. The directory name is used when empty.">
            {(control) => (
              <Input
                {...control}
                autoComplete="off"
                value={name}
                onChange={(event) => {
                  setName(event.currentTarget.value);
                }}
              />
            )}
          </Field>
        </div>
        <ActionError message={failure} />
        <div className={styles.formActions}>
          <Button type="submit" disabled={busy}>
            Add project
          </Button>
          {onCancel === undefined ? null : (
            <TextButton onClick={onCancel}>Discard changes</TextButton>
          )}
        </div>
      </form>
      {browsing ? (
        <ProjectFolderDialog
          initialPath={path.trim()}
          onClose={() => {
            setBrowsing(false);
          }}
          onChoose={(folder) => {
            setPath(folder);
            setProblem(undefined);
            setFailure(null);
            setBrowsing(false);
          }}
        />
      ) : null}
    </>
  );
}

const COLUMNS = ["Name", "Id", "Path", "Default branch", "Harness", "Tasks"] as const;

/** The projects as rows that each open to the project's options below them. */
function ProjectList({
  projects,
  defaultReviewRounds,
  gateConfigs,
  onSettingsChange,
  onHarnessChange,
  onUpdate,
  onRemove,
  copy,
}: {
  projects: readonly ProjectSummary[];
  gateConfigs: ProjectsPageProps["gateConfigs"];
  defaultReviewRounds: number;
  onSettingsChange: ProjectsPageProps["onSettingsChange"];
  onHarnessChange: ProjectsPageProps["onHarnessChange"];
  onUpdate: ProjectsPageProps["onUpdate"];
  onRemove: ProjectsPageProps["onRemove"];
  copy: CopyText | undefined;
}) {
  return (
    <div className={styles.list}>
      {/* Each cell names its column again for assistive technology and on a narrow screen. */}
      <div className={styles.head} aria-hidden="true">
        {COLUMNS.map((column) => (
          <span key={column}>{column}</span>
        ))}
      </div>
      <ul className={styles.rows}>
        {projects.map((project) => (
          <ProjectRow
            key={project.id}
            project={project}
            gate={gateConfigs[project.id]}
            defaultReviewRounds={defaultReviewRounds}
            onSettingsChange={onSettingsChange}
            onHarnessChange={onHarnessChange}
            onUpdate={onUpdate}
            onRemove={onRemove}
            copy={copy}
          />
        ))}
      </ul>
    </div>
  );
}

/** One project: its facts in a row, and its settings and gate checks in a panel under it. */
function ProjectRow({
  project,
  defaultReviewRounds,
  gate,
  onSettingsChange,
  onHarnessChange,
  onUpdate,
  onRemove,
  copy,
}: {
  project: ProjectSummary;
  gate: GateConfigView | undefined;
  defaultReviewRounds: number;
  onSettingsChange: ProjectsPageProps["onSettingsChange"];
  onHarnessChange: ProjectsPageProps["onHarnessChange"];
  onUpdate: ProjectsPageProps["onUpdate"];
  onRemove: ProjectsPageProps["onRemove"];
  copy: CopyText | undefined;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();

  return (
    <li className={styles.item}>
      <div className={styles.row}>
        <h3 className={styles.name}>{project.name}</h3>
        <Cell label="Id" machine>
          {project.id}
        </Cell>
        <Cell label="Path" machine>
          {project.repoPath}
        </Cell>
        <Cell label="Default branch" machine>
          {project.defaultBranch}
        </Cell>
        <Cell label="Harness" machine>
          {project.harness}
        </Cell>
        <Cell label="Tasks">
          <TaskCounts project={project} />
        </Cell>
        <div className={styles.toggle}>
          <TextButton
            aria-expanded={open}
            aria-controls={panelId}
            aria-label={`${open ? "Hide" : "Show"} options of ${project.name}`}
            onClick={() => {
              setOpen(!open);
            }}
          >
            {open ? "Hide options" : "Show options"}
          </TextButton>
        </div>
      </div>
      <div id={panelId} className={styles.panel} hidden={!open}>
        {open ? (
          <div className={styles.project}>
            <div className={styles.settings}>
              <h4 className={styles.subhead}>Name and branch</h4>
              <ProjectFacts
                key={`${project.name}\n${project.defaultBranch}`}
                project={project}
                onSave={(patch) => onUpdate(project.id, patch)}
              />
              <h4 className={styles.subhead}>Settings</h4>
              <p className="t-meta">
                Set a runtime for each role in Agent settings. The herdr plugin uses the harness
                below.
              </p>
              <div className={styles.fields}>
                <HarnessField
                  key={project.harness}
                  harness={project.harness}
                  onSave={(harness) => onHarnessChange(project.id, harness)}
                />
                <ReviewRoundsField
                  key={project.settings.reviewRounds}
                  value={project.settings.reviewRounds}
                  onSave={(reviewRounds) => onSettingsChange(project.id, { reviewRounds })}
                  project={{
                    defaultRounds: defaultReviewRounds,
                    onReset: () => onSettingsChange(project.id, { reviewRounds: null }),
                  }}
                />
                <SettingsFields
                  label={`Settings of ${project.name}`}
                  settings={project.settings}
                  onChange={(patch) => onSettingsChange(project.id, patch)}
                />
              </div>
            </div>
            <div className={styles.gate}>
              <h4 className={styles.subhead}>Gate checks</h4>
              <GateChecks gate={gate} repoPath={project.repoPath} copy={copy} />
            </div>
            <RemoveProject project={project} onRemove={() => onRemove(project.id)} />
          </div>
        ) : null}
      </div>
    </li>
  );
}

/**
 * A project's name and default branch, saved with one button. Key it by the saved values: the
 * draft then starts again from the server's whenever they change.
 */
function ProjectFacts({
  project,
  onSave,
}: {
  project: ProjectSummary;
  onSave: (patch: ProjectPatch) => void | Promise<void>;
}) {
  const [name, setName] = useState(project.name);
  const [branch, setBranch] = useState(project.defaultBranch);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const patch: ProjectPatch = {};
  if (name.trim() !== project.name) patch.name = name.trim();
  if (branch.trim() !== project.defaultBranch) patch.defaultBranch = branch.trim();
  const blank = name.trim() === "" || branch.trim() === "";

  function save(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setFailure(null);
    Promise.resolve(onSave(patch))
      .catch((reason: unknown) => {
        setFailure(errorMessage(reason));
      })
      .finally(() => {
        setBusy(false);
      });
  }

  return (
    <form className={styles.facts} noValidate onSubmit={save}>
      <Field label="Name">
        {(control) => (
          <Input
            {...control}
            autoComplete="off"
            value={name}
            onChange={(event) => {
              setName(event.currentTarget.value);
            }}
          />
        )}
      </Field>
      <Field label="Default branch" hint="Task branches start from it and pull requests target it.">
        {(control) => (
          <Input
            {...control}
            machine
            spellCheck={false}
            autoComplete="off"
            value={branch}
            onChange={(event) => {
              setBranch(event.currentTarget.value);
            }}
          />
        )}
      </Field>
      <TextButton type="submit" disabled={busy || blank || Object.keys(patch).length === 0}>
        Save name and branch
      </TextButton>
      <ActionError message={failure} />
    </form>
  );
}

/** `Remove project` and its confirmation, which says what goes and that the repository stays. */
function RemoveProject({
  project,
  onRemove,
}: {
  project: ProjectSummary;
  onRemove: () => void | Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // fctry refuses to remove a project with tasks that are not finished or cancelled.
  const { active, needs_human: stopped, paused } = project.taskCounts;
  const open = active + stopped + paused;

  function remove() {
    setBusy(true);
    setFailure(null);
    Promise.resolve(onRemove())
      .then(() => {
        setConfirming(false);
      })
      .catch((reason: unknown) => {
        setFailure(errorMessage(reason));
      })
      .finally(() => {
        setBusy(false);
      });
  }

  return (
    <div className={styles.remove}>
      <TextButton
        aria-label={`Remove project ${project.name}`}
        onClick={() => {
          setFailure(null);
          setConfirming(true);
        }}
      >
        Remove project
      </TextButton>
      {open === 0 ? null : (
        <p className="t-meta">
          {open === 1 ? "1 task is" : `${String(open)} tasks are`} still open. Cancel or finish
          {open === 1 ? " it" : " them"} first; fctry refuses to remove a project with open tasks.
        </p>
      )}
      {confirming ? (
        <Modal
          title={`Remove ${project.name}?`}
          sentence={
            <>
              fctry forgets the project and deletes its tasks, with their history, from its own
              database. The repository at <span className="mono">{project.repoPath}</span>, its
              branches and worktrees are not touched.
            </>
          }
          onSubmit={remove}
          onClose={() => {
            setConfirming(false);
          }}
          buttons={
            <Button type="submit" disabled={busy}>
              Remove project
            </Button>
          }
        >
          <ActionError message={failure} />
        </Modal>
      ) : null}
    </div>
  );
}

/** A fact of a project row, with its column name before it. */
function Cell({
  label,
  machine = false,
  children,
}: {
  label: string;
  machine?: boolean;
  children: ReactNode;
}) {
  return (
    <p className={styles.cell}>
      <span className={styles.label}>{label} </span>
      <span className={cx(machine && "mono", styles.wrap)}>{children}</span>
    </p>
  );
}

/**
 * The command that starts an agent through herdr: a known agent from the list, or any program
 * with its arguments. Saved with its button; key it by the saved harness to reset the draft.
 */
function HarnessField({
  harness,
  onSave,
}: {
  harness: string;
  onSave: (harness: string) => void | Promise<void>;
}) {
  const [draft, setDraft] = useState(harness);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const listId = useId();
  const next = draft.trim();

  function save(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setFailure(null);
    Promise.resolve(onSave(next))
      .catch((reason: unknown) => {
        setFailure(errorMessage(reason));
      })
      .finally(() => {
        setBusy(false);
      });
  }

  return (
    <form className={styles.harness} noValidate onSubmit={save}>
      <Field
        label="Harness"
        hint="Used for roles assigned to herdr. Enter an agent and its arguments, such as codex --model o3. The herdr terminal supports known agents. The desktop app can run any program."
      >
        {(control) => (
          <Input
            {...control}
            machine
            list={listId}
            spellCheck={false}
            autoComplete="off"
            value={draft}
            onChange={(event) => {
              setDraft(event.currentTarget.value);
            }}
          />
        )}
      </Field>
      <datalist id={listId}>
        {HERDR_AGENT_KINDS.map((kind) => (
          <option key={kind} value={kind} />
        ))}
      </datalist>
      <TextButton type="submit" disabled={busy || next === "" || next === harness}>
        Save harness
      </TextButton>
      <ActionError message={failure} />
    </form>
  );
}

/** The three settings of a project, or of new projects; each change is saved at once. */
function SettingsFields({
  label,
  settings,
  onChange,
}: {
  /** Names the group for assistive technology. */
  label: string;
  settings: Pick<ProjectSettings, "worktrees" | "autoLaunch">;
  onChange: (patch: ProjectSettingsPatch) => void | Promise<void>;
}) {
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function change(patch: ProjectSettingsPatch) {
    setBusy(true);
    setFailure(null);
    Promise.resolve(onChange(patch))
      .catch((reason: unknown) => {
        setFailure(errorMessage(reason));
      })
      .finally(() => {
        setBusy(false);
      });
  }

  return (
    <div className={styles.fields} role="group" aria-label={label}>
      <Checkbox
        label="Create a worktree per task"
        checked={settings.worktrees}
        disabled={busy}
        onChange={(event) => {
          change({ worktrees: event.currentTarget.checked });
        }}
      />
      <Checkbox
        label="Launch a reviewer when a task enters review"
        checked={settings.autoLaunch.reviewer}
        disabled={busy}
        onChange={(event) => {
          change({ autoLaunch: { reviewer: event.currentTarget.checked } });
        }}
      />
      <Checkbox
        label="Launch a worker when a task returns to an agent stage"
        hint="Otherwise a live worker only gets the continue prompt."
        checked={settings.autoLaunch.worker}
        disabled={busy}
        onChange={(event) => {
          change({ autoLaunch: { worker: event.currentTarget.checked } });
        }}
      />
      <ActionError message={failure} />
    </div>
  );
}

/** The gate file relative to the repository when it lies inside it, absolute otherwise. */
export function gateFileLabel(path: string, repoPath: string): string {
  const root = repoPath.endsWith("/") ? repoPath : `${repoPath}/`;
  return path.startsWith(root) ? path.slice(root.length) : path;
}

function GateChecks({
  gate,
  repoPath,
  copy,
}: {
  gate: GateConfigView | undefined;
  repoPath: string;
  copy: CopyText | undefined;
}) {
  if (gate === undefined) return <p className="t-meta">Reading the gate.</p>;
  if (!gate.exists) {
    return (
      <>
        <p className="t-card">{NO_GATE_FILE}</p>
        <CopyBlock
          label="Example gate file"
          note={
            <>
              Run <code>/fctry:gate</code> to save checks in the repository or only in your local
              project settings.
            </>
          }
          caption="Gate configuration"
          text={EXAMPLE_GATE_FILE}
          {...(copy === undefined ? {} : { copy })}
        />
      </>
    );
  }
  const source = gate.path === null ? "Local project settings" : gateFileLabel(gate.path, repoPath);
  if (gate.config === null) {
    return (
      <>
        <ActionError message="The gate file is invalid, so every gate run is red with the check gate-config. Fix these lines in the main checkout." />
        <MachinePanel
          caption={source}
          badge={`${String(gate.problems.length)} problems`}
          tone="hold"
          pre
        >
          {gate.problems.join("\n")}
        </MachinePanel>
      </>
    );
  }
  const { config } = gate;
  return (
    <>
      <Kv
        items={[
          { key: "source", value: source, machine: gate.scope === "repo" },
          { key: "budget", value: `${String(config.budgetSeconds)} s` },
        ]}
      />
      <Table
        caption={`Gate checks of ${source}`}
        rows={config.checks}
        rowKey={(row) => row.id}
        empty="No project checks. Only plugin checks and proofs run."
        columns={[
          { key: "id", header: "Check", machine: true, cell: (row) => row.id },
          {
            key: "run",
            header: "Command",
            machine: true,
            cell: (row) => <span className={styles.wrap}>{row.run}</span>,
          },
          { key: "fix", header: "Fix", cell: (row) => row.fix ?? null },
          {
            key: "files",
            header: "Files",
            cell: (row) =>
              row.files === undefined ? "every change" : <code>{row.files.join(" ")}</code>,
          },
        ]}
      />
    </>
  );
}
