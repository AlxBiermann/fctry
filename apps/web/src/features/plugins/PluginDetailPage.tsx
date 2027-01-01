import { type PluginDetail, type PluginManifest, type ProcessPatch } from "@fctry/core";
import { useState, type ReactNode } from "react";
import { ActionMenu, Button, Kv, Table, TextButton } from "../../components/index.ts";
import { Modal } from "../../lib/Modal.tsx";
import { withProject } from "../../lib/project.ts";
import {
  ActionError,
  AdminPage,
  AdminSection,
  errorMessage,
  plainLink,
  type RenderLink,
} from "../settings/AdminLayout.tsx";
import { formatMoment } from "../stats/format.ts";
import { PluginFiles, type ReadPluginFile } from "./PluginFiles.tsx";
import { PluginJobs, type RunJob } from "./PluginJobs.tsx";
import { PluginState, SCOPE_WORDS } from "./PluginsPage.tsx";
import { hasSettingsPage, pluginHolds, pluginSettingsHref } from "./settingsPage.ts";
import styles from "./PluginDetailPage.module.css";

export type PluginAction = "approve" | "enable" | "disable" | "reload";

const PLUGIN_ACTION_LABELS: Readonly<Record<PluginAction, string>> = {
  approve: "Approve and enable",
  enable: "Enable plugin",
  disable: "Disable plugin",
  reload: "Reload",
};

/** The button text of an action; approving a plugin that is already enabled only approves it. */
export function pluginActionLabel(action: PluginAction, plugin: PluginDetail): string {
  return action === "approve" && plugin.enabled ? "Approve" : PLUGIN_ACTION_LABELS[action];
}

/** Whether the plugin's code waits for a human's approval: never approved, or changed since. */
function awaitsApproval(plugin: PluginDetail): boolean {
  return plugin.state === "needs_approval" || (plugin.needsApproval && !plugin.approved);
}

/** The view's one primary action and its text actions for a plugin in its current state. */
export function pluginActions(plugin: PluginDetail): {
  primary: PluginAction | null;
  secondary: PluginAction[];
} {
  // The built-in plugin is always enabled and cannot be disabled.
  if (plugin.scope === "builtin") return { primary: null, secondary: ["reload"] };
  if (plugin.state === "error") {
    return { primary: "reload", secondary: plugin.enabled ? ["disable"] : [] };
  }
  // Approval comes first: an enabled plugin whose files changed stays enabled and waits for it.
  if (awaitsApproval(plugin)) {
    return { primary: "approve", secondary: plugin.enabled ? ["disable"] : [] };
  }
  if (plugin.enabled) return { primary: null, secondary: ["disable", "reload"] };
  return { primary: "enable", secondary: [] };
}

export interface PluginDetailPageProps {
  plugin: PluginDetail;
  /** Runs `plugin.approve`, `plugin.enable`, `plugin.disable` or `plugin.reload`. A rejection shows its message. */
  onAction: (action: PluginAction) => void | Promise<void>;
  /** Runs `plugin.remove`; the route then goes back to the list. A rejection shows in the dialog. */
  onRemove: () => void | Promise<void>;
  /** Reads one file for the viewer: `plugin.file`. */
  readFile: ReadPluginFile;
  /** Runs `plugin.run` for one scheduled job. */
  onRunJob: RunJob;
  /** The Plugins list, `/plugins` by default. */
  listHref?: string;
  renderLink?: RenderLink;
}

/** What approving a plugin means; shown wherever a plugin waits for approval. */
export const TRUST_SENTENCE =
  "Its server code runs with the fctry daemon’s permissions. It can read and change files, start programs and access the network. Hooks, gate checks and shell actions can run commands on this machine. Agent launches can send prompts and task details to an external service.";

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/** What a manifest declares that runs code or commands or changes a process, one line each. */
export function declarations(manifest: PluginManifest, skills: number): string[] {
  const lines: string[] = [];
  if (manifest.server !== undefined) lines.push("Server code: server.mjs runs in the daemon.");
  if (manifest.agentRuntime) {
    const fields = manifest.agentRuntime.fields ?? [];
    lines.push(
      "Adds an agent runtime. Assigned roles can send it task instructions and use it for automatic starts.",
    );
    if (fields.length) {
      lines.push(`Role settings include ${fields.map((field) => field.label).join(", ")}.`);
    }
  }
  if (manifest.ui !== undefined) {
    lines.push("Interface code: ui.mjs runs in this page and draws the plugin's elements.");
  }
  const count = (items: readonly unknown[] | undefined) => items?.length ?? 0;
  const hooks = count(manifest.hooks);
  if (hooks > 0) lines.push(`${plural(hooks, "hook runs", "hooks run")} a command on events.`);
  const patches = count(manifest.patches);
  if (patches > 0) {
    lines.push(
      `${plural(patches, "patch changes", "patches change")} a process of another plugin.`,
    );
  }
  const checks = count(manifest.gateChecks);
  if (checks > 0) {
    lines.push(
      `${plural(checks, "gate check runs", "gate checks run")} a command on every gate run.`,
    );
  }
  const starts = count(manifest.actions?.filter((action) => action.via === "agent"));
  if (starts > 0) {
    lines.push(
      `${plural(starts, "action starts", "actions start")} an agent on a task after you confirm.`,
    );
  }
  const actions = count(manifest.actions) - starts;
  if (actions > 0) {
    lines.push(
      `${plural(actions, "action runs", "actions run")} a command when a person starts it.`,
    );
  }
  const launchers = count(manifest.launchers);
  if (launchers > 0) {
    lines.push(
      `${plural(launchers, "launcher starts", "launchers start")} an agent with a prompt.`,
    );
  }
  const processes = count(manifest.processes);
  if (processes > 0) lines.push(`Adds ${plural(processes, "process", "processes")}.`);
  const settings = count(manifest.settings);
  if (settings > 0) lines.push(`Declares ${plural(settings, "setting", "settings")}.`);
  const buttons = count(manifest.buttons);
  if (buttons > 0) {
    lines.push(
      `${plural(buttons, "button runs", "buttons run")} a command of the plugin when you click it on the plugin's settings page.`,
    );
  }
  if (skills > 0) lines.push(`Ships ${plural(skills, "skill", "skills")}.`);
  return lines;
}

function code(text: string): ReactNode {
  return <code className={styles.code}>{text}</code>;
}

function patchChanges(patch: ProcessPatch): ReactNode[] {
  const changes: ReactNode[] = [];
  for (const [stage, skill] of Object.entries(patch.stageSkills ?? {})) {
    changes.push(
      skill === null ? (
        <>Stage {code(stage)} runs no skill</>
      ) : (
        <>
          Stage {code(stage)} runs skill {code(skill)}
        </>
      ),
    );
  }
  for (const [limit, value] of Object.entries(patch.limits ?? {})) {
    changes.push(
      <>
        Limit {code(limit)} is {value}
      </>,
    );
  }
  for (const insert of patch.insertStages ?? []) {
    changes.push(
      <>
        Inserts stage {code(insert.stage.id)} after {code(insert.after)}
        {insert.guards.length === 0 ? null : <>, guarded by {code(insert.guards.join(", "))}</>}
      </>,
    );
  }
  return changes;
}

/** A plugin's page: what it adds and changes, its files with sizes and sha256, and its actions. */
export function PluginDetailPage({
  plugin,
  onAction,
  onRemove,
  readFile,
  onRunJob,
  listHref = "/plugins",
  renderLink = plainLink,
}: PluginDetailPageProps) {
  const [busy, setBusy] = useState<PluginAction | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const { primary, secondary } = pluginActions(plugin);
  const [removing, setRemoving] = useState(false);
  const manifest = plugin.manifest;
  const waiting = awaitsApproval(plugin);

  function run(action: PluginAction) {
    setBusy(action);
    setFailure(null);
    Promise.resolve(onAction(action))
      .catch((reason: unknown) => {
        setFailure(errorMessage(reason));
      })
      .finally(() => {
        setBusy(null);
      });
  }

  const elements = manifest === null ? [] : interfaceRows(manifest);
  const declared = manifest === null ? [] : declarations(manifest, plugin.skills.length);
  const showDisable = manifest?.agentRuntime && primary === null && secondary.includes("disable");

  return (
    <AdminPage
      trail={renderLink(listHref, "Plugins")}
      title={plugin.name}
      summary={plugin.description ?? undefined}
      actions={
        <>
          {primary === null ? null : (
            <Button
              disabled={busy !== null}
              onClick={() => {
                run(primary);
              }}
            >
              {pluginActionLabel(primary, plugin)}
            </Button>
          )}
          {showDisable && (
            <TextButton
              disabled={busy !== null}
              onClick={() => {
                run("disable");
              }}
            >
              {pluginActionLabel("disable", plugin)}
            </TextButton>
          )}
          <ActionMenu label="More plugin actions" disabled={busy !== null}>
            {secondary
              .filter((action) => !showDisable || action !== "disable")
              .map((action) => (
                <button
                  type="button"
                  key={action}
                  onClick={() => {
                    run(action);
                  }}
                >
                  {pluginActionLabel(action, plugin)}
                </button>
              ))}
            {plugin.scope === "builtin" ? null : (
              <button
                type="button"
                data-danger
                onClick={() => {
                  setRemoving(true);
                }}
              >
                Remove plugin
              </button>
            )}
          </ActionMenu>
        </>
      }
    >
      <div className={styles.top}>
        {waiting ? (
          <div className={styles.approval} data-hold={pluginHolds(plugin) ? "" : undefined}>
            <p>
              This plugin waits for your approval before it runs.
              {plugin.approvalReason === null ? null : <> {plugin.approvalReason}</>}
            </p>
            <p className={styles.trust}>
              Read what it declares and its files below, then approve it.
            </p>
          </div>
        ) : null}
        <Kv
          items={[
            { key: "id", value: plugin.id, machine: true },
            { key: "state", value: <PluginState plugin={plugin} /> },
            {
              key: "scope",
              value:
                plugin.scope === "project" && plugin.projectId !== null
                  ? `project ${plugin.projectId}`
                  : SCOPE_WORDS[plugin.scope],
            },
            { key: "version", value: plugin.version, machine: true },
            { key: "path", value: plugin.path, machine: true },
            {
              key: "loaded",
              // `loadedAt` keeps the last load; a plugin that is not enabled now is not loaded.
              value:
                plugin.state === "enabled" && plugin.loadedAt !== null
                  ? formatMoment(plugin.loadedAt)
                  : "not loaded",
            },
            ...(manifest !== null && hasSettingsPage(manifest)
              ? [
                  {
                    key: "settings",
                    value: renderLink(pluginSettingsHref(plugin.id), "Open in Settings"),
                  },
                ]
              : []),
            ...(manifest?.agentRuntime
              ? [
                  {
                    key: "agent runtime",
                    value:
                      plugin.enabled && plugin.state === "enabled"
                        ? renderLink(
                            withProject("/settings/agents", plugin.projectId),
                            "Assign roles in Agent settings",
                          )
                        : "Enable this plugin to assign it to a worker or reviewer.",
                  },
                ]
              : []),
          ]}
        />
        {removing && plugin.scope !== "builtin" ? (
          <RemovePlugin
            name={plugin.name}
            path={plugin.path}
            onRemove={onRemove}
            onClose={() => {
              setRemoving(false);
            }}
          />
        ) : null}
        <ActionError message={failure} />
      </div>

      {manifest === null ? null : (
        <AdminSection title="What it declares" note={TRUST_SENTENCE}>
          {declared.length === 0 ? (
            <p className={styles.empty}>Declares no code, command or process change.</p>
          ) : (
            <ul className={styles.declared}>
              {declared.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
        </AdminSection>
      )}

      {plugin.jobs.length === 0 ? null : (
        <AdminSection
          title="Scheduled jobs"
          note="They run in the daemon while the plugin is loaded."
        >
          <PluginJobs jobs={plugin.jobs} onRun={onRunJob} />
        </AdminSection>
      )}

      <AdminSection
        title="Files"
        note="The approval covers every file listed here; a change to any of them asks for approval again."
      >
        <PluginFiles files={plugin.files} readFile={readFile} />
      </AdminSection>

      {manifest === null ? (
        <AdminSection title="Manifest">
          <p className="t-card">
            The manifest does not parse, so its contents are unknown. Fix{" "}
            <code>fctry-plugin.json</code>, then reload.
          </p>
        </AdminSection>
      ) : (
        <>
          <AdminSection title="Processes">
            <MachineList items={plugin.processes} empty="Adds no process." />
          </AdminSection>

          <AdminSection title="Patches" note="Changes to processes of other plugins.">
            <Table
              caption="Process patches"
              rows={manifest.patches ?? []}
              rowKey={(row) => row.process}
              empty="Changes no process."
              columns={[
                { key: "process", header: "Process", machine: true, cell: (row) => row.process },
                {
                  key: "changes",
                  header: "Changes",
                  cell: (row) => (
                    <ul role="list" className={styles.lines}>
                      {patchChanges(row).map((change, index) => (
                        <li key={index}>{change}</li>
                      ))}
                    </ul>
                  ),
                },
              ]}
            />
          </AdminSection>

          <AdminSection
            title="Skills"
            note={
              manifest.entrySkill === true ? (
                <>
                  The skill {plugin.id} is an entry skill. Run <code>fctry skills install</code>{" "}
                  again to get <code>/fctry:{plugin.id}</code> in your agent.
                </>
              ) : undefined
            }
          >
            <MachineList
              items={plugin.skills.map((skill) => `skill://${plugin.id}/${skill}/SKILL.md`)}
              empty="Ships no skill."
            />
          </AdminSection>

          <AdminSection
            title="Actions"
            note={
              manifest.actions?.some((action) => action.via === "agent") === true
                ? "Agent actions use a launcher from this plugin and the runtime assigned to its role. You confirm each start on the task."
                : "Actions run only when you choose them on a task or board."
            }
          >
            <Table
              caption="Actions"
              rows={manifest.actions ?? []}
              rowKey={(row) => row.id}
              empty="Declares no action."
              columns={[
                { key: "title", header: "Action", cell: (row) => row.title },
                {
                  key: "applies",
                  header: "Applies to",
                  machine: true,
                  cell: (row) =>
                    row.appliesTo.stages === undefined
                      ? row.appliesTo.process
                      : `${row.appliesTo.process} ${row.appliesTo.stages.join(", ")}`,
                },
                {
                  key: "via",
                  header: "Runs in",
                  cell: (row) => (row.via === "agent" ? "Agent runtime" : row.via),
                },
                {
                  key: "run",
                  header: "Command or launcher",
                  machine: true,
                  cell: (row) => row.run,
                },
              ]}
            />
          </AdminSection>

          <AdminSection title="Hooks" note="Commands run on events, with the event on stdin.">
            <Table
              caption="Hooks"
              rows={manifest.hooks ?? []}
              rowKey={(row) => `${row.on} ${row.run}`}
              empty="Runs no hook."
              columns={[
                { key: "on", header: "Event", machine: true, cell: (row) => row.on },
                { key: "run", header: "Command", machine: true, cell: (row) => row.run },
              ]}
            />
          </AdminSection>

          {(manifest.gateChecks ?? []).length === 0 ? null : (
            <AdminSection title="Gate checks">
              <Table
                caption="Gate checks"
                rows={manifest.gateChecks ?? []}
                rowKey={(row) => row.id}
                columns={[
                  {
                    key: "id",
                    header: "Check",
                    machine: true,
                    cell: (row) => `${plugin.id}:${row.id}`,
                  },
                  { key: "run", header: "Command", machine: true, cell: (row) => row.run },
                  { key: "fix", header: "Fix", cell: (row) => row.fix ?? null },
                ]}
              />
            </AdminSection>
          )}

          {(manifest.launchers ?? []).length === 0 ? null : (
            <AdminSection title="Launchers">
              <Table
                caption="Launchers"
                rows={manifest.launchers ?? []}
                rowKey={(row) => row.id}
                columns={[
                  { key: "title", header: "Launcher", cell: (row) => row.title },
                  {
                    key: "harness",
                    header: "Harness",
                    cell: (row) => row.harness ?? "project harness",
                  },
                  { key: "prompt", header: "Prompt", machine: true, cell: (row) => row.prompt },
                ]}
              />
            </AdminSection>
          )}

          {elements.length === 0 ? null : (
            <AdminSection title="Interface" note="Custom elements from ui.mjs.">
              <Table
                caption="Cards, views, tabs and the settings page"
                rows={elements}
                rowKey={(row) => `${row.kind} ${row.name}`}
                columns={[
                  { key: "kind", header: "Kind", cell: (row) => row.kind },
                  { key: "name", header: "Name", cell: (row) => row.name },
                  { key: "element", header: "Element", machine: true, cell: (row) => row.element },
                ]}
              />
            </AdminSection>
          )}
        </>
      )}
    </AdminPage>
  );
}

/** One short machine value per line, without table rules. */
function MachineList({ items, empty }: { items: readonly string[]; empty: string }) {
  if (items.length === 0) return <p className={styles.empty}>{empty}</p>;
  return (
    <ul role="list" className={styles.machineList}>
      {items.map((item) => (
        <li key={item} className="mono">
          {item}
        </li>
      ))}
    </ul>
  );
}

function interfaceRows(
  manifest: PluginManifest,
): { kind: string; name: string; element: string }[] {
  return [
    ...Object.entries(manifest.cards ?? {}).map(([name, element]) => ({
      kind: "card",
      name,
      element,
    })),
    ...(manifest.views ?? []).map((view) => ({
      kind: "view",
      name: view.title,
      element: view.element,
    })),
    ...(manifest.tabs ?? []).map((tab) => ({ kind: "tab", name: tab.title, element: tab.element })),
    ...(manifest.settingsPage === undefined
      ? []
      : [{ kind: "settings page", name: manifest.name, element: manifest.settingsPage.element }]),
  ];
}

/** `Remove plugin` and its confirmation, which says what goes and that the directory stays. */
function RemovePlugin({
  name,
  path,
  onRemove,
  onClose,
}: {
  name: string;
  path: string;
  onRemove: () => void | Promise<void>;
  onClose: () => void;
}) {
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function remove() {
    setBusy(true);
    setFailure(null);
    Promise.resolve(onRemove())
      .catch((reason: unknown) => {
        setFailure(errorMessage(reason));
      })
      .finally(() => {
        setBusy(false);
      });
  }

  return (
    <Modal
      title={`Remove ${name}?`}
      sentence={
        <>
          fctry unregisters the plugin and deletes its stored data, settings and secrets. The
          directory <span className="mono">{path}</span> stays on disk.
        </>
      }
      onSubmit={remove}
      onClose={onClose}
      buttons={
        <Button type="submit" disabled={busy}>
          Remove plugin
        </Button>
      }
    >
      <ActionError message={failure} />
    </Modal>
  );
}
