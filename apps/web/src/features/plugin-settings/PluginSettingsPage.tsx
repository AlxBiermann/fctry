import type { PluginDetail, PluginSettingValue } from "@fctry/core";
import type { ReactNode } from "react";
import { AppLink } from "../cards/link.tsx";
import { PluginButtons, type RunButton } from "../plugins/PluginButtons.tsx";
import { PluginSettingsForm } from "../plugins/PluginSettingsForm.tsx";
import { ProjectSettings } from "../plugins/ProjectSettings.tsx";
import { PLUGIN_STEPS, pluginSettingsHref } from "../plugins/settingsPage.ts";
import { AdminPage, AdminSection } from "../settings/AdminLayout.tsx";
import styles from "./PluginSettingsPage.module.css";

type PluginState = PluginDetail["state"];

/** The words under a plugin's name in the list; none while it is enabled. */
const STATE_WORDS: Readonly<Record<Exclude<PluginState, "enabled">, string>> = {
  disabled: "disabled",
  needs_approval: "needs approval",
  error: "did not load",
};

/** Why the plugin does not run now, above its settings. */
const STATE_SENTENCES: Readonly<Record<Exclude<PluginState, "enabled">, string>> = {
  needs_approval: "This plugin waits for your approval before it runs.",
  disabled: "This plugin is disabled. Its settings are kept and apply once it is enabled.",
  error: "This plugin did not load.",
};

/** A state that needs a human: waiting for approval or failed to load. */
function holds(state: PluginState): boolean {
  return state === "needs_approval" || state === "error";
}

export interface PluginSettingsPageProps {
  /** The plugins that offer a settings page, in list order. */
  plugins: readonly Pick<PluginDetail, "id" | "name" | "state">[];
  /** The chosen plugin; null when the id names none or none exists. */
  plugin: PluginDetail | null;
  /** The id from the URL when it names no listed plugin. */
  missing?: string | undefined;
  /** The projects, for settings kept per project. */
  projects: readonly { id: string; name: string }[];
  /** Start the per-project form on the project named by the link or sidebar. */
  selectedProject?: string | undefined;
  /** The plugin's own element, rendered by the route; undefined when it declares none or may not render. */
  element?: ReactNode;
  /** Links to the other pages of Settings. */
  nav?: ReactNode;
  /** Link to a plugin's settings page; `pluginSettingsHref` by default. */
  pluginHref?: (id: string) => string;
  /** Runs `plugin.configure` for the plugin, or with `project` for one project. */
  onConfigure: (
    values: Record<string, PluginSettingValue>,
    project: string | undefined,
  ) => void | Promise<void>;
  /** Runs a declared button's command with `{}`; resolves with the command's result. */
  onRunButton: RunButton;
}

/**
 * Settings, `Plugins`: the plugins that offer settings on a list beside the chosen plugin's page,
 * which holds its own element, the form of its declared settings and its buttons.
 */
export function PluginSettingsPage({
  plugins,
  plugin,
  missing,
  projects,
  selectedProject,
  element,
  nav,
  pluginHref = pluginSettingsHref,
  onConfigure,
  onRunButton,
}: PluginSettingsPageProps) {
  return (
    <AdminPage
      title={plugin?.name ?? "Plugin settings"}
      summary={plugin?.description ?? undefined}
      nav={nav}
    >
      {plugins.length === 0 ? (
        <p className="t-card">
          No plugin offers settings. A plugin that declares settings, buttons or a settings page is
          listed here. <AppLink href="/plugins">See all plugins</AppLink>
        </p>
      ) : (
        <div className={styles.layout}>
          <nav aria-label="Plugins with settings" className={styles.list}>
            <ul role="list" className={styles.items}>
              {plugins.map((item) => (
                <li key={item.id}>
                  <AppLink
                    href={pluginHref(item.id)}
                    className={styles.link}
                    current={item.id === plugin?.id}
                  >
                    <span>{item.name}</span>
                    {item.state === "enabled" ? null : (
                      <span className={styles.state} data-hold={holds(item.state) ? "" : undefined}>
                        {STATE_WORDS[item.state]}
                      </span>
                    )}
                  </AppLink>
                </li>
              ))}
            </ul>
          </nav>
          <div className={styles.body}>
            {plugin === null ? (
              <p className="t-card">No plugin {missing} offers settings. Pick one in the list.</p>
            ) : (
              <PluginBody
                key={plugin.id}
                plugin={plugin}
                projects={projects}
                selectedProject={selectedProject}
                element={element}
                onConfigure={onConfigure}
                onRunButton={onRunButton}
              />
            )}
          </div>
        </div>
      )}
    </AdminPage>
  );
}

/** The chosen plugin's page: why it does not run, its element, its form and buttons, its page. */
function PluginBody({
  plugin,
  projects,
  selectedProject,
  element,
  onConfigure,
  onRunButton,
}: Pick<
  PluginSettingsPageProps,
  "projects" | "selectedProject" | "element" | "onConfigure" | "onRunButton"
> & {
  plugin: PluginDetail;
}) {
  const settings = plugin.manifest?.settings ?? [];
  const pluginSettings = settings.filter((setting) => setting.scope === undefined);
  const projectSettings = settings.filter((setting) => setting.scope === "project");
  const pluginPage = `/plugins/${encodeURIComponent(plugin.id)}`;
  return (
    <>
      {plugin.state === "enabled" ? null : (
        <div className={styles.notice} data-hold={holds(plugin.state) ? "" : undefined}>
          <p>{STATE_SENTENCES[plugin.state]}</p>
          <p>
            <AppLink href={pluginPage}>{PLUGIN_STEPS[plugin.state]}</AppLink>
          </p>
        </div>
      )}

      {element}

      {settings.length === 0 ? null : (
        <AdminSection
          title="Settings"
          note="Declared by the plugin. A secret is stored by fctry and never shown again."
        >
          {pluginSettings.length === 0 ? null : (
            <PluginSettingsForm
              label={`Settings of ${plugin.name}`}
              settings={pluginSettings}
              values={plugin.settings.values}
              onSave={(values) => onConfigure(values, undefined)}
            />
          )}
          {projectSettings.length === 0 ? null : (
            <ProjectSettings
              key={selectedProject ?? ""}
              initialProject={selectedProject}
              plugin={plugin}
              projects={projects}
              settings={projectSettings}
              onSave={(values, project) => onConfigure(values, project)}
            />
          )}
          {plugin.buttons.length === 0 ? null : (
            <PluginButtons buttons={plugin.buttons} onRun={onRunButton} />
          )}
        </AdminSection>
      )}

      {settings.length > 0 || plugin.buttons.length === 0 ? null : (
        <AdminSection
          title="Commands"
          note="Declared by the plugin; each runs one of its commands."
        >
          <PluginButtons buttons={plugin.buttons} onRun={onRunButton} />
        </AdminSection>
      )}

      <p className="t-card">
        <AppLink href={pluginPage}>The plugin's files and approval</AppLink>
      </p>
    </>
  );
}
