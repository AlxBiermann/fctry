import type { GateConfigView, ProjectSettingsPatch, ProjectSummary, TaskStatus } from "@fctry/core";
import { useId, useState, type SyntheticEvent } from "react";
import {
  Button,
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

export const NO_GATE_FILE = "No .fctry/gate.json in this repository.";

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

export interface ProjectsPageProps {
  projects: readonly ProjectSummary[];
  /** `gate.config` per project id; a missing entry is still loading. */
  gateConfigs: Readonly<Record<string, GateConfigView>>;
  /** Runs `project.add`. A rejection shows its message under the form. */
  onAdd: (input: AddProjectInput) => void | Promise<void>;
  /** Runs `project.update` with a settings patch. A rejection shows its message. */
  onSettingsChange: (project: string, patch: ProjectSettingsPatch) => void | Promise<void>;
  copy?: CopyText;
}

/** Projects: the table, the `Add project` form, and per project its settings and gate checks. */
export function ProjectsPage({
  projects,
  gateConfigs,
  onAdd,
  onSettingsChange,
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
        <Table
          caption="Projects"
          rows={projects}
          rowKey={(row) => row.id}
          empty="No project yet. Add a git repository by its path."
          columns={[
            { key: "name", header: "Name", cell: (row) => <strong>{row.name}</strong> },
            { key: "id", header: "Id", machine: true, cell: (row) => row.id },
            {
              key: "path",
              header: "Path",
              machine: true,
              cell: (row) => <span className={styles.pathCell}>{row.repoPath}</span>,
            },
            {
              key: "branch",
              header: "Default branch",
              machine: true,
              cell: (row) => row.defaultBranch,
            },
            { key: "harness", header: "Harness", cell: (row) => row.harness },
            { key: "tasks", header: "Tasks", cell: (row) => <TaskCounts project={row} /> },
          ]}
        />
      </AdminSection>

      {projects.map((project) => (
        <ProjectSection
          key={project.id}
          project={project}
          gate={gateConfigs[project.id]}
          onSettingsChange={onSettingsChange}
          copy={copy}
        />
      ))}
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
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleId = useId();

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = path.trim();
    if (trimmed === "") {
      setProblem("Type the path of a git repository.");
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
      setFailure(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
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
          hint="The main checkout of a git repository."
          {...(problem === undefined ? {} : { error: problem })}
        >
          {(control) => (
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
  );
}

function ProjectSection({
  project,
  gate,
  onSettingsChange,
  copy,
}: {
  project: ProjectSummary;
  gate: GateConfigView | undefined;
  onSettingsChange: ProjectsPageProps["onSettingsChange"];
  copy: CopyText | undefined;
}) {
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { settings } = project;

  function change(patch: ProjectSettingsPatch) {
    setBusy(true);
    setFailure(null);
    Promise.resolve(onSettingsChange(project.id, patch))
      .catch((reason: unknown) => {
        setFailure(errorMessage(reason));
      })
      .finally(() => {
        setBusy(false);
      });
  }

  return (
    <AdminSection title={project.name}>
      <div className={styles.project}>
        <div className={styles.settings}>
          <h3 className={styles.subhead}>Settings</h3>
          <p className="t-meta">The two launch settings take effect while herdr is enabled.</p>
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
        <div className={styles.gate}>
          <h3 className={styles.subhead}>Gate checks</h3>
          <GateChecks gate={gate} repoPath={project.repoPath} copy={copy} />
        </div>
      </div>
    </AdminSection>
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
  if (gate === undefined) return <p className="t-meta">Reading the gate file.</p>;
  if (!gate.exists) {
    return (
      <>
        <p className="t-card">{NO_GATE_FILE}</p>
        <CopyBlock
          label="Example gate file"
          note={
            <>
              Commit it as <code>.fctry/gate.json</code> on the default branch.
            </>
          }
          caption=".fctry/gate.json"
          text={EXAMPLE_GATE_FILE}
          {...(copy === undefined ? {} : { copy })}
        />
      </>
    );
  }
  const file = gateFileLabel(gate.path, repoPath);
  if (gate.config === null) {
    return (
      <>
        <ActionError message="The gate file is invalid, so every gate run is red with the check gate-config. Fix these lines in the main checkout." />
        <MachinePanel
          caption={file}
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
          { key: "file", value: file, machine: true },
          { key: "budget", value: `${String(config.budgetSeconds)} s` },
        ]}
      />
      <Table
        caption={`Gate checks of ${file}`}
        rows={config.checks}
        rowKey={(row) => row.id}
        empty="The gate file lists no check. Only proofs run."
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
