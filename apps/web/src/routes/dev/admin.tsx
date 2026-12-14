import { createFileRoute, notFound, useNavigate } from "@tanstack/react-router";
import { applyAgentsPatch } from "@fctry/core";
import type {
  AgentsView,
  Launcher,
  PluginDetail,
  ProjectSettings,
  ProjectSettingsPatch,
  ProjectSummary,
  SettingsView,
  Stats,
} from "@fctry/core";
import { useState } from "react";
import { Field, Select } from "../../components/index.ts";
import { ImprovePage } from "../../features/improve/ImprovePage.tsx";
import {
  correctionReportFixture,
  errorsFixture,
  unclassifiedFixture,
} from "../../features/improve/fixtures.ts";
import { PluginSettingsPage } from "../../features/plugin-settings/PluginSettingsPage.tsx";
import { PluginDetailPage } from "../../features/plugins/PluginDetailPage.tsx";
import { PluginsPage } from "../../features/plugins/PluginsPage.tsx";
import {
  brokenPluginFixture,
  corePluginFixture,
  dependabotPluginFixture,
  docsPluginFixture,
  pluginDetailFixtures,
  pluginListFixture,
} from "../../features/plugins/fixtures.ts";
import { hasSettingsPage } from "../../features/plugins/settingsPage.ts";
import { ProjectsPage } from "../../features/projects/ProjectsPage.tsx";
import { gateConfigsFixture, projectsFixture } from "../../features/projects/fixtures.ts";
import { AgentsPage } from "../../features/settings/AgentsPage.tsx";
import { SettingsNav } from "../../features/settings/SettingsNav.tsx";
import { SettingsPage } from "../../features/settings/SettingsPage.tsx";
import {
  agentsFixture,
  agentsProjectFixture,
  noHerdrSettingsFixture,
  releaseFixture,
  settingsFixture,
} from "../../features/settings/fixtures.ts";
import { StatsPage } from "../../features/stats/StatsPage.tsx";
import { emptyStatsFixture, statsFixture } from "../../features/stats/fixtures.ts";
import { stressOf, stressed, type Stress } from "./-stress.ts";

const PAGES = [
  { id: "stats", title: "Stats" },
  { id: "stats-empty", title: "Stats, nothing measured" },
  { id: "improve", title: "Corrections" },
  { id: "improve-empty", title: "Corrections, empty" },
  { id: "plugins", title: "Plugins" },
  { id: "plugin-approval", title: "Plugin needing approval" },
  { id: "plugin-core", title: "Built-in plugin" },
  { id: "plugin-disabled", title: "Plugin disabled" },
  { id: "plugin-error", title: "Plugin in error" },
  { id: "plugin-settings", title: "Plugin settings" },
  { id: "plugin-settings-buttons", title: "Plugin settings with buttons" },
  { id: "plugin-settings-empty", title: "Plugin settings, none" },
  { id: "projects", title: "Projects" },
  { id: "projects-empty", title: "Projects, empty" },
  { id: "settings", title: "Settings" },
  { id: "settings-no-herdr", title: "Settings without herdr" },
  { id: "agents", title: "Agents, all projects" },
  { id: "agents-project", title: "Agents of a project" },
] as const;
type PageId = (typeof PAGES)[number]["id"];

function isPage(value: unknown): value is PageId {
  return PAGES.some((page) => page.id === value);
}

// Development only: the admin views from fixtures, for design review.
export const Route = createFileRoute("/dev/admin")({
  validateSearch: (search: Record<string, unknown>): { page?: PageId; stress?: Stress } => ({
    ...(isPage(search.page) ? { page: search.page } : {}),
    ...stressOf(search),
  }),
  beforeLoad: () => {
    if (!import.meta.env.DEV) notFound({ throw: true });
  },
  component: Admin,
});

/** A short delay, so the busy states of the pages show. */
function pause(): Promise<void> {
  // The web tsconfig's lib predates Promise.withResolvers.
  return new Promise((resolve) => {
    setTimeout(resolve, 300);
  });
}

function Admin() {
  const { page = "stats", stress } = Route.useSearch();
  const navigate = useNavigate({ from: "/dev/admin" });
  return (
    <div style={{ display: "grid", gap: "2rem" }}>
      <div style={{ maxWidth: "20rem" }}>
        <Field label="Development view" hint="Admin pages rendered from fixtures.">
          {(control) => (
            <Select
              {...control}
              value={page}
              onChange={(event) => {
                const value = event.currentTarget.value;
                if (isPage(value)) {
                  void navigate({ search: { page: value, ...(stress ? { stress } : {}) } });
                }
              }}
            >
              {PAGES.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.title}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <AdminView key={`${page} ${stress ?? ""}`} page={page} stress={stress} />
    </div>
  );
}

function AdminView({ page, stress }: { page: PageId; stress: Stress | undefined }) {
  switch (page) {
    case "stats":
      return <StatsDemo initial={stressed(statsFixture, stress)} />;
    case "stats-empty":
      return <StatsDemo initial={emptyStatsFixture} />;
    case "improve":
      return <ImproveDemo stress={stress} />;
    case "improve-empty":
      return (
        <ImprovePage
          report={{ due: [], classes: [] }}
          unclassified={[]}
          errors={[]}
          onClassify={() => undefined}
          onResolveError={() => undefined}
        />
      );
    case "plugins":
      return (
        <PluginsPage
          plugins={stressed(pluginListFixture, stress)}
          projects={projectsFixture}
          onAdd={async ({ path }) => {
            await pause();
            if (!path.endsWith("/plugin")) {
              throw new Error(`invalid_input: path: ${path} has no fctry-plugin.json`);
            }
          }}
          pluginHref={pluginHref}
        />
      );
    case "plugin-approval":
      return <PluginDemo plugin={stressed(dependabotPluginFixture, stress)} onAction={pause} />;
    case "plugin-core":
      return <PluginDemo plugin={stressed(corePluginFixture, stress)} onAction={pause} />;
    case "plugin-disabled":
      return <PluginDemo plugin={stressed(docsPluginFixture, stress)} onAction={pause} />;
    case "plugin-settings":
      return <PluginSettingsDemo chosen="dependabot" stress={stress} />;
    case "plugin-settings-buttons":
      return <PluginSettingsDemo chosen="notify" stress={stress} />;
    case "plugin-settings-empty":
      return <PluginSettingsDemo chosen={null} stress={stress} />;
    case "plugin-error":
      return (
        <PluginDemo
          plugin={stressed(brokenPluginFixture, stress)}
          onAction={() =>
            Promise.reject(
              new Error("plugin_error: views.0.element: must start with fctry-release-notes-"),
            )
          }
        />
      );
    case "projects":
      return <ProjectsDemo initial={stressed(projectsFixture, stress)} stress={stress} />;
    case "projects-empty":
      return <ProjectsDemo initial={[]} stress={stress} />;
    case "settings":
      return <SettingsDemo initial={stressed(settingsFixture, stress)} />;
    case "settings-no-herdr":
      return <SettingsDemo initial={stressed(noHerdrSettingsFixture, stress)} />;
    case "agents":
      return <AgentsDemo initial={stressed(agentsFixture, stress)} />;
    case "agents-project":
      return <AgentsDemo initial={stressed(agentsProjectFixture, stress)} />;
  }
}

function pluginHref(id: string): string {
  const target = {
    core: "plugin-core",
    dependabot: "plugin-approval",
    docs: "plugin-disabled",
    "release-notes": "plugin-error",
  }[id];
  return target === undefined ? "/dev/admin" : `/dev/admin?page=${target}`;
}

function StatsDemo({ initial }: { initial: Stats }) {
  const [stats, setStats] = useState(initial);
  return (
    <StatsPage
      stats={stats}
      onPeriodChange={(days) => {
        setStats({ ...stats, days });
      }}
    />
  );
}

function ImproveDemo({ stress }: { stress: Stress | undefined }) {
  const [unclassified, setUnclassified] = useState(() => stressed(unclassifiedFixture, stress));
  const [errors, setErrors] = useState(() => stressed(errorsFixture, stress));
  return (
    <ImprovePage
      report={stressed(correctionReportFixture, stress)}
      unclassified={unclassified}
      errors={errors}
      onClassify={async (id) => {
        await pause();
        setUnclassified((rows) => rows.filter((row) => row.id !== id));
      }}
      onResolveError={async (id) => {
        await pause();
        setErrors((rows) =>
          rows.map((row) =>
            row.id === id ? { ...row, resolvedAt: new Date().toISOString() } : row,
          ),
        );
      }}
    />
  );
}

function ProjectsDemo({
  initial,
  stress,
}: {
  initial: ProjectSummary[];
  stress: Stress | undefined;
}) {
  const [projects, setProjects] = useState(initial);
  const [defaults, setDefaults] = useState(settingsFixture.config.projectDefaults);
  return (
    <ProjectsPage
      projects={projects}
      defaults={defaults}
      defaultReviewRounds={settingsFixture.config.reviewRounds}
      onDefaultsChange={async (patch) => {
        await pause();
        setDefaults((current) => ({
          ...mergeSettings(current, patch),
          harness: patch.harness ?? current.harness,
        }));
      }}
      gateConfigs={stressed(gateConfigsFixture, stress)}
      onAdd={async ({ path, name }) => {
        await pause();
        if (!path.startsWith("/")) throw new Error("invalid_input: path: must be an absolute path");
        const id = path.split("/").at(-1)?.toLowerCase() ?? "repo";
        const { harness, ...settings } = defaults;
        setProjects((rows) => [
          ...rows,
          {
            id,
            name: name ?? id,
            repoPath: path,
            defaultBranch: "main",
            harness,
            settings: { ...settings, agents: {} },
            createdAt: new Date().toISOString(),
            taskCounts: { active: 0, paused: 0, needs_human: 0, done: 0, cancelled: 0 },
          },
        ]);
      }}
      onSettingsChange={async (id, patch) => {
        await pause();
        setProjects((rows) =>
          rows.map((row) =>
            row.id === id ? { ...row, settings: mergeSettings(row.settings, patch) } : row,
          ),
        );
      }}
      onHarnessChange={async (id, harness) => {
        await pause();
        setProjects((rows) => rows.map((row) => (row.id === id ? { ...row, harness } : row)));
      }}
      onUpdate={async (id, patch) => {
        await pause();
        setProjects((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
      }}
      onRemove={async (id) => {
        await pause();
        const row = projects.find((project) => project.id === id);
        const open =
          row === undefined
            ? 0
            : row.taskCounts.active + row.taskCounts.paused + row.taskCounts.needs_human;
        if (open > 0) throw new Error(`Project has ${String(open)} open tasks. Cancel them first.`);
        setProjects((rows) => rows.filter((project) => project.id !== id));
      }}
    />
  );
}

/** A plugin page whose files and jobs answer from the fixture after a short pause. */
function PluginDemo({ plugin, onAction }: { plugin: PluginDetail; onAction: () => Promise<void> }) {
  return (
    <PluginDetailPage
      plugin={plugin}
      onAction={onAction}
      onRemove={pause}
      readFile={async (path) => {
        await pause();
        if (path.endsWith(".db")) return { path, text: "", truncated: false, binary: true };
        const lines = Array.from(
          { length: 80 },
          (_, index) => `// line ${String(index + 1)} of ${path}`,
        );
        return { path, text: lines.join("\n"), truncated: path === "server.mjs", binary: false };
      }}
      onRunJob={pause}
    />
  );
}

/**
 * Settings, Plugins from the fixtures: `chosen` names the plugin shown, null shows the page
 * without any plugin that offers settings. Settings and buttons answer after a short pause.
 */
function PluginSettingsDemo({
  chosen,
  stress,
}: {
  chosen: string | null;
  stress: Stress | undefined;
}) {
  const listed =
    chosen === null
      ? []
      : stressed(pluginDetailFixtures, stress).filter(
          (plugin) => plugin.manifest !== null && hasSettingsPage(plugin.manifest),
        );
  const initial = listed.find((plugin) => plugin.id === chosen) ?? null;
  const [settings, setSettings] = useState(initial?.settings);
  const plugin = initial === null || settings === undefined ? null : { ...initial, settings };
  return (
    <PluginSettingsPage
      plugins={listed}
      plugin={plugin}
      projects={projectsFixture}
      nav={<SettingsNav current="plugins" />}
      pluginHref={(id) =>
        `/dev/admin?page=${id === "notify" ? "plugin-settings-buttons" : "plugin-settings"}`
      }
      element={
        chosen === "dependabot" ? (
          <section>
            <h2 className="t-object">Connection</h2>
            <p className="t-card">The plugin's own element renders here.</p>
          </section>
        ) : undefined
      }
      onConfigure={async (values, project) => {
        await pause();
        if (values.intervalMinutes === 7)
          throw new Error("invalid_input: intervalMinutes: 7 is unlucky");
        const stored = (key: string) => ({ value: values[key] ?? null, set: values[key] !== null });
        setSettings((current) => {
          if (current === undefined) return current;
          return project === undefined
            ? {
                ...current,
                values: {
                  ...current.values,
                  ...Object.fromEntries(Object.keys(values).map((key) => [key, stored(key)])),
                },
              }
            : {
                ...current,
                projects: {
                  ...current.projects,
                  [project]: {
                    ...current.projects[project],
                    ...Object.fromEntries(Object.keys(values).map((key) => [key, stored(key)])),
                  },
                },
              };
        });
      }}
      onRunButton={async (command) => {
        await pause();
        return { message: `Ran ${command}.` };
      }}
    />
  );
}

/** Settings with a patch applied: values the patch leaves out keep their value. */
function mergeSettings<T extends Pick<ProjectSettings, "worktrees" | "autoLaunch">>(
  settings: T,
  patch: ProjectSettingsPatch,
): T {
  return {
    ...settings,
    worktrees: patch.worktrees ?? settings.worktrees,
    ...(patch.reviewRounds === undefined ? {} : { reviewRounds: patch.reviewRounds ?? undefined }),
    autoLaunch: {
      reviewer: patch.autoLaunch?.reviewer ?? settings.autoLaunch.reviewer,
      worker: patch.autoLaunch?.worker ?? settings.autoLaunch.worker,
    },
  };
}

function AgentsDemo({ initial }: { initial: AgentsView }) {
  const [view, setView] = useState(initial);
  const [scheduler, setScheduler] = useState(settingsFixture.config.scheduler);
  return (
    <AgentsPage
      view={view}
      nav={<SettingsNav current="agents" />}
      herdrEnabled={settingsFixture.config.herdr.enabled}
      scheduler={scheduler}
      onSchedulerSave={(patch) => {
        setScheduler((current) => ({
          maxConcurrentAgents: patch.maxConcurrentAgents ?? current.maxConcurrentAgents,
          maxRetries: patch.maxRetries ?? current.maxRetries,
          autoLaunch: patch.autoLaunch ?? current.autoLaunch,
        }));
      }}
      onSave={async (process, entry) => {
        await pause();
        if (entry?.harness?.worker === "fail") {
          throw new Error("invalid_input: harness: must be a program and its arguments");
        }
        setView((current) =>
          current.project === null
            ? { ...current, defaults: applyAgentsPatch(current.defaults, { [process]: entry }) }
            : {
                ...current,
                overrides: applyAgentsPatch(current.overrides ?? {}, { [process]: entry }),
              },
        );
      }}
      onShowAll={() => {
        setView(agentsFixture);
      }}
    />
  );
}

function SettingsDemo({ initial }: { initial: SettingsView }) {
  const [settings, setSettings] = useState(initial);
  const [release, setRelease] = useState(releaseFixture);
  return (
    <SettingsPage
      settings={settings}
      onReviewRoundsChange={async (reviewRounds) => {
        await pause();
        setSettings((view) => ({ ...view, config: { ...view.config, reviewRounds } }));
      }}
      onHerdrChange={async (enabled) => {
        await pause();
        setSettings((view) => ({
          ...view,
          config: { ...view.config, herdr: { ...view.config.herdr, enabled } },
        }));
      }}
      onHerdrClientChange={async (client) => {
        await pause();
        setSettings((view) => ({
          ...view,
          config: { ...view.config, herdr: { ...view.config.herdr, client } },
        }));
      }}
      onLaunchersChange={async (launchers: Launcher[]) => {
        await pause();
        setSettings((view) => ({ ...view, config: { ...view.config, launchers } }));
      }}
      release={release}
      onCheckNow={async () => {
        await pause();
        const next = { ...release, checkedAt: new Date().toISOString() };
        setRelease(next);
        return next;
      }}
      onUpdateCheckChange={async (updateCheck) => {
        await pause();
        setSettings((view) => ({ ...view, config: { ...view.config, updateCheck } }));
      }}
    />
  );
}
