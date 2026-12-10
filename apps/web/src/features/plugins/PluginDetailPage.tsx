import {
  APPROVAL_FILES,
  type PluginDetail,
  type PluginFile,
  type PluginManifest,
  type ProcessPatch,
} from "@fctry/core";
import { useState, type ReactNode } from "react";
import { Button, Kv, Table, TextButton, type TableColumn } from "../../components/index.ts";
import {
  ActionError,
  AdminPage,
  AdminSection,
  errorMessage,
  plainLink,
  type RenderLink,
} from "../settings/AdminLayout.tsx";
import { formatBytes, formatMoment } from "../stats/format.ts";
import { PluginState, SCOPE_WORDS } from "./PluginsPage.tsx";
import styles from "./PluginDetailPage.module.css";

export type PluginAction = "approve" | "enable" | "disable" | "reload";

export const PLUGIN_ACTION_LABELS: Readonly<Record<PluginAction, string>> = {
  approve: "Approve and enable",
  enable: "Enable plugin",
  disable: "Disable plugin",
  reload: "Reload",
};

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
  if (plugin.enabled) return { primary: null, secondary: ["disable", "reload"] };
  const approve = plugin.state === "needs_approval" || (plugin.needsApproval && !plugin.approved);
  return { primary: approve ? "approve" : "enable", secondary: [] };
}

export interface PluginDetailPageProps {
  plugin: PluginDetail;
  /** Runs `plugin.approve`, `plugin.enable`, `plugin.disable` or `plugin.reload`. A rejection shows its message. */
  onAction: (action: PluginAction) => void | Promise<void>;
  /** The Plugins list, `/plugins` by default. */
  listHref?: string;
  renderLink?: RenderLink;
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
  listHref = "/plugins",
  renderLink = plainLink,
}: PluginDetailPageProps) {
  const [busy, setBusy] = useState<PluginAction | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const { primary, secondary } = pluginActions(plugin);
  const manifest = plugin.manifest;
  const codeFiles = plugin.files.filter((file) =>
    APPROVAL_FILES.some((name) => name === file.path),
  );
  const otherFiles = plugin.files.filter(
    (file) => !APPROVAL_FILES.some((name) => name === file.path),
  );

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

  const fileColumns: TableColumn<PluginFile>[] = [
    { key: "path", header: "File", machine: true, cell: (row) => row.path },
    { key: "size", header: "Size", align: "end", cell: (row) => formatBytes(row.size) },
    {
      key: "sha",
      header: "sha256",
      machine: true,
      cell: (row) => <span className={styles.hash}>{row.sha256}</span>,
    },
  ];
  const elements = manifest === null ? [] : interfaceRows(manifest);

  return (
    <AdminPage
      trail={renderLink(listHref, "Plugins")}
      title={plugin.name}
      summary={plugin.description ?? undefined}
      actions={
        primary === null ? undefined : (
          <Button
            disabled={busy !== null}
            onClick={() => {
              run(primary);
            }}
          >
            {PLUGIN_ACTION_LABELS[primary]}
          </Button>
        )
      }
    >
      <div className={styles.top}>
        {plugin.state === "needs_approval" || (plugin.needsApproval && !plugin.approved) ? (
          <p className={styles.approval}>
            This plugin runs code in the daemon or changes a process. Check its files and changes
            below, then approve it.
          </p>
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
              value: plugin.loadedAt === null ? "not loaded" : formatMoment(plugin.loadedAt),
            },
          ]}
        />
        {secondary.length === 0 ? null : (
          <div className={styles.actions}>
            {secondary.map((action) => (
              <TextButton
                key={action}
                disabled={busy !== null}
                onClick={() => {
                  run(action);
                }}
              >
                {PLUGIN_ACTION_LABELS[action]}
              </TextButton>
            ))}
          </div>
        )}
        <ActionError message={failure} />
      </div>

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
              manifest.entrySkill === true
                ? `The skill ${plugin.id} is an entry skill. Run "fctry skills install" again to get /fctry:${plugin.id} in your agent.`
                : undefined
            }
          >
            <MachineList
              items={plugin.skills.map((skill) => `skill://${plugin.id}/${skill}/SKILL.md`)}
              empty="Ships no skill."
            />
          </AdminSection>

          <AdminSection
            title="Actions"
            note="Actions run only when a human starts them from a task."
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
                { key: "via", header: "Runs in", cell: (row) => row.via },
                { key: "run", header: "Command", machine: true, cell: (row) => row.run },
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
                caption="Cards, views and tabs"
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

      <AdminSection
        title="Code files"
        note="A change to fctry-plugin.json, server.mjs or ui.mjs resets the approval."
      >
        <Table
          caption="Code files with sizes and sha256"
          rows={codeFiles}
          rowKey={(row) => row.path}
          empty="No code file."
          columns={fileColumns}
        />
      </AdminSection>

      {otherFiles.length === 0 ? null : (
        <details>
          <summary className={styles.summary}>
            {otherFiles.length} {otherFiles.length === 1 ? "other file" : "other files"}
          </summary>
          <Table
            caption="Other files with sizes and sha256"
            rows={otherFiles}
            rowKey={(row) => row.path}
            columns={fileColumns}
          />
        </details>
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
  ];
}
