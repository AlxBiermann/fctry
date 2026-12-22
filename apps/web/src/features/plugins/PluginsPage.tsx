import type { PluginScope, PluginSummary } from "@fctry/core";
import { useId, useState, type SyntheticEvent } from "react";
import { Button, Field, Input, Select, Table, TextButton } from "../../components/index.ts";
import { pathProblem, withoutPathPrefix } from "../../lib/paths.ts";
import {
  ActionError,
  AdminPage,
  AdminSection,
  errorMessage,
  plainLink,
  type RenderLink,
} from "../settings/AdminLayout.tsx";
import { pluginHolds } from "./settingsPage.ts";
import styles from "./PluginsPage.module.css";

export const SCOPE_WORDS: Readonly<Record<PluginScope, string>> = {
  builtin: "built-in",
  global: "global",
  project: "project",
};

/** The state word of a plugin: `enabled`, `disabled`, `needs approval` or `error: <message>`. */
export function pluginStateText(plugin: Pick<PluginSummary, "state" | "error">): string {
  switch (plugin.state) {
    case "enabled":
      return "enabled";
    case "disabled":
      return "disabled";
    case "needs_approval":
      return "needs approval";
    case "error":
      return plugin.error === null ? "error" : `error: ${plugin.error}`;
  }
}

/** A plugin's state, in `--hold-text` when it failed or lost its approval ({@link pluginHolds}). */
export function PluginState({
  plugin,
}: {
  plugin: Pick<PluginSummary, "state" | "error" | "approvalReason">;
}) {
  return (
    <span className={styles.state} data-hold={pluginHolds(plugin) ? "" : undefined}>
      {pluginStateText(plugin)}
    </span>
  );
}

/** `plugin.add`: a plugin directory, for every project or for one. */
export interface AddPluginInput {
  path: string;
  scope: "global" | "project";
  project?: string;
}

export interface PluginsPageProps {
  plugins: readonly PluginSummary[];
  /** The projects a plugin can be added for. */
  projects: readonly { id: string; name: string }[];
  /** Runs `plugin.add`. A rejection shows its message under the form. */
  onAdd: (input: AddPluginInput) => void | Promise<void>;
  /** Link to a plugin's page, `/plugins/<id>` by default. */
  pluginHref?: (id: string) => string;
  renderLink?: RenderLink;
}

/** Plugins: every registered plugin with scope, version and state, and `Add plugin from path`. */
export function PluginsPage({
  plugins,
  projects,
  onAdd,
  pluginHref = (id) => `/plugins/${id}`,
  renderLink = plainLink,
}: PluginsPageProps) {
  const [adding, setAdding] = useState(false);
  const waiting = plugins.filter((plugin) => plugin.state === "needs_approval").length;
  const failing = plugins.filter((plugin) => plugin.state === "error").length;
  const summary = [
    `${String(plugins.length)} ${plugins.length === 1 ? "plugin" : "plugins"}.`,
    waiting === 0 ? null : `${String(waiting)} ${waiting === 1 ? "needs" : "need"} approval.`,
    failing === 0 ? null : `${String(failing)} failed to load.`,
  ]
    .filter((part) => part !== null)
    .join(" ");

  return (
    <AdminPage
      title="Plugins"
      summary={summary}
      actions={
        adding ? undefined : (
          <Button
            onClick={() => {
              setAdding(true);
            }}
          >
            Add plugin from path
          </Button>
        )
      }
    >
      {adding ? (
        <AddPluginForm
          projects={projects}
          onAdd={async (input) => {
            await onAdd(input);
            setAdding(false);
          }}
          onCancel={() => {
            setAdding(false);
          }}
        />
      ) : null}
      <AdminSection
        title="Registered plugins"
        note={
          <>
            A new plugin starts disabled. Start one with{" "}
            <code>fctry plugin scaffold &lt;id&gt;</code>.
          </>
        }
      >
        <Table
          caption="Plugins"
          rows={plugins}
          rowKey={(row) => row.id}
          empty={
            <>
              No plugin is registered. Scaffold one with{" "}
              <code>fctry plugin scaffold &lt;id&gt;</code>.
            </>
          }
          columns={[
            {
              key: "name",
              header: "Name",
              cell: (row) => (
                <span className={styles.name}>{renderLink(pluginHref(row.id), row.name)}</span>
              ),
            },
            { key: "id", header: "Id", machine: true, cell: (row) => row.id },
            {
              key: "scope",
              header: "Scope",
              cell: (row) =>
                row.scope === "project" && row.projectId !== null
                  ? `project ${row.projectId}`
                  : SCOPE_WORDS[row.scope],
            },
            { key: "version", header: "Version", machine: true, cell: (row) => row.version },
            { key: "state", header: "State", cell: (row) => <PluginState plugin={row} /> },
          ]}
        />
      </AdminSection>
    </AdminPage>
  );
}

function AddPluginForm({
  projects,
  onAdd,
  onCancel,
}: {
  projects: PluginsPageProps["projects"];
  onAdd: (input: AddPluginInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [path, setPath] = useState("");
  const [project, setProject] = useState("");
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleId = useId();

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = path.trim();
    const found = pathProblem(trimmed, "Type the absolute path of a plugin directory.");
    if (found !== null) {
      setProblem(found);
      return;
    }
    setProblem(undefined);
    setFailure(null);
    setBusy(true);
    try {
      await onAdd(
        project === ""
          ? { path: trimmed, scope: "global" }
          : { path: trimmed, scope: "project", project },
      );
    } catch (error) {
      setFailure(withoutPathPrefix(errorMessage(error)));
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
        Add plugin from path
      </h2>
      <p className="t-meta">
        The directory holds <code>fctry-plugin.json</code>. The plugin starts disabled; one that
        runs code or commands asks for your approval before it can be enabled.
      </p>
      <div className={styles.formFields}>
        <Field
          label="Path"
          hint="The absolute path of the plugin directory."
          {...(problem === undefined ? {} : { error: problem })}
        >
          {(control) => (
            <Input
              {...control}
              machine
              autoFocus
              spellCheck={false}
              autoComplete="off"
              value={path}
              onChange={(event) => {
                setPath(event.currentTarget.value);
              }}
            />
          )}
        </Field>
        <Field label="For" hint="Every project, or only one.">
          {(control) => (
            <Select
              {...control}
              value={project}
              onChange={(event) => {
                setProject(event.currentTarget.value);
              }}
            >
              <option value="">Every project</option>
              {projects.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <ActionError message={failure} />
      <div className={styles.formActions}>
        <Button type="submit" disabled={busy}>
          Add plugin
        </Button>
        <TextButton onClick={onCancel}>Discard changes</TextButton>
      </div>
    </form>
  );
}
