import type { PluginScope, PluginSummary } from "@fctry/core";
import { Table } from "../../components/index.ts";
import { AdminPage, AdminSection, plainLink, type RenderLink } from "../settings/AdminLayout.tsx";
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

/** A plugin's state; an error or a pending approval needs a human and reads in `--hold-text`. */
export function PluginState({ plugin }: { plugin: Pick<PluginSummary, "state" | "error"> }) {
  return (
    <span
      className={styles.state}
      data-hold={plugin.state === "error" || plugin.state === "needs_approval" ? "" : undefined}
    >
      {pluginStateText(plugin)}
    </span>
  );
}

export interface PluginsPageProps {
  plugins: readonly PluginSummary[];
  /** Link to a plugin's page, `/plugins/<id>` by default. */
  pluginHref?: (id: string) => string;
  renderLink?: RenderLink;
}

/** Plugins: every registered plugin with scope, version and state. */
export function PluginsPage({
  plugins,
  pluginHref = (id) => `/plugins/${id}`,
  renderLink = plainLink,
}: PluginsPageProps) {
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
    <AdminPage title="Plugins" summary={summary}>
      <AdminSection
        title="Registered plugins"
        note={
          <>
            Add one with <code>fctry plugin add &lt;path&gt;</code> or start one with{" "}
            <code>fctry plugin scaffold &lt;id&gt;</code>.
          </>
        }
      >
        <Table
          caption="Plugins"
          rows={plugins}
          rowKey={(row) => row.id}
          empty='No plugin is registered. Scaffold one with "fctry plugin scaffold <id>".'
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
