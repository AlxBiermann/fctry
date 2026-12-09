import { createFileRoute, notFound, useNavigate } from "@tanstack/react-router";
import type { Launcher, ProjectSummary, SettingsView, Stats, Theme } from "@fctry/core";
import { useState } from "react";
import { Field, Select } from "../../components/index.ts";
import { ImprovePage } from "../../features/improve/ImprovePage.tsx";
import {
  correctionReportFixture,
  errorsFixture,
  unclassifiedFixture,
} from "../../features/improve/fixtures.ts";
import { PluginDetailPage } from "../../features/plugins/PluginDetailPage.tsx";
import { PluginsPage } from "../../features/plugins/PluginsPage.tsx";
import {
  brokenPluginFixture,
  corePluginFixture,
  dependabotPluginFixture,
  docsPluginFixture,
  pluginListFixture,
} from "../../features/plugins/fixtures.ts";
import { ProjectsPage } from "../../features/projects/ProjectsPage.tsx";
import { gateConfigsFixture, projectsFixture } from "../../features/projects/fixtures.ts";
import { SettingsPage } from "../../features/settings/SettingsPage.tsx";
import { noHerdrSettingsFixture, settingsFixture } from "../../features/settings/fixtures.ts";
import { StatsPage } from "../../features/stats/StatsPage.tsx";
import {
  emptyStatsFixture,
  statsFixture,
  stageTitlesFixture,
  statsProjectsFixture,
} from "../../features/stats/fixtures.ts";
import { applyTheme, readTheme } from "../../shell/index.ts";

const PAGES = [
  { id: "stats", title: "Stats" },
  { id: "stats-empty", title: "Stats, nothing measured" },
  { id: "improve", title: "Improve" },
  { id: "improve-empty", title: "Improve, empty" },
  { id: "plugins", title: "Plugins" },
  { id: "plugin-approval", title: "Plugin needing approval" },
  { id: "plugin-core", title: "Built-in plugin" },
  { id: "plugin-disabled", title: "Plugin disabled" },
  { id: "plugin-error", title: "Plugin in error" },
  { id: "projects", title: "Projects" },
  { id: "projects-empty", title: "Projects, empty" },
  { id: "settings", title: "Settings" },
  { id: "settings-no-herdr", title: "Settings without herdr" },
] as const;
type PageId = (typeof PAGES)[number]["id"];

function isPage(value: unknown): value is PageId {
  return PAGES.some((page) => page.id === value);
}

// Development only: the admin views from fixtures, for design review.
export const Route = createFileRoute("/dev/admin")({
  validateSearch: (search: Record<string, unknown>): { page?: PageId } =>
    isPage(search.page) ? { page: search.page } : {},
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
  const { page = "stats" } = Route.useSearch();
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
                if (isPage(value)) void navigate({ search: { page: value } });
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
      <AdminView key={page} page={page} />
    </div>
  );
}

function AdminView({ page }: { page: PageId }) {
  switch (page) {
    case "stats":
      return <StatsDemo initial={statsFixture} />;
    case "stats-empty":
      return <StatsDemo initial={emptyStatsFixture} />;
    case "improve":
      return <ImproveDemo />;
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
      return <PluginsPage plugins={pluginListFixture} pluginHref={pluginHref} />;
    case "plugin-approval":
      return <PluginDetailPage plugin={dependabotPluginFixture} onAction={pause} />;
    case "plugin-core":
      return <PluginDetailPage plugin={corePluginFixture} onAction={pause} />;
    case "plugin-disabled":
      return <PluginDetailPage plugin={docsPluginFixture} onAction={pause} />;
    case "plugin-error":
      return (
        <PluginDetailPage
          plugin={brokenPluginFixture}
          onAction={() =>
            Promise.reject(
              new Error("plugin_error: views.0.element: must start with fctry-release-notes-"),
            )
          }
        />
      );
    case "projects":
      return <ProjectsDemo initial={projectsFixture} />;
    case "projects-empty":
      return <ProjectsDemo initial={[]} />;
    case "settings":
      return <SettingsDemo initial={settingsFixture} />;
    case "settings-no-herdr":
      return <SettingsDemo initial={noHerdrSettingsFixture} />;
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
      projects={statsProjectsFixture}
      stageTitles={stageTitlesFixture}
      onProjectChange={(projectId) => {
        setStats({ ...stats, projectId });
      }}
      onPeriodChange={(days) => {
        setStats({ ...stats, days });
      }}
    />
  );
}

function ImproveDemo() {
  const [unclassified, setUnclassified] = useState(unclassifiedFixture);
  const [errors, setErrors] = useState(errorsFixture);
  return (
    <ImprovePage
      report={correctionReportFixture}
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

function ProjectsDemo({ initial }: { initial: ProjectSummary[] }) {
  const [projects, setProjects] = useState(initial);
  return (
    <ProjectsPage
      projects={projects}
      gateConfigs={gateConfigsFixture}
      onAdd={async ({ path, name }) => {
        await pause();
        if (!path.startsWith("/")) throw new Error("invalid_input: path: must be an absolute path");
        const id = path.split("/").at(-1)?.toLowerCase() ?? "repo";
        setProjects((rows) => [
          ...rows,
          {
            id,
            name: name ?? id,
            repoPath: path,
            defaultBranch: "main",
            harness: "claude",
            settings: { worktrees: true, autoLaunch: { reviewer: true, worker: false } },
            createdAt: new Date().toISOString(),
            taskCounts: { active: 0, paused: 0, needs_human: 0, done: 0, cancelled: 0 },
          },
        ]);
      }}
      onSettingsChange={async (id, patch) => {
        await pause();
        setProjects((rows) =>
          rows.map((row) =>
            row.id === id
              ? {
                  ...row,
                  settings: {
                    worktrees: patch.worktrees ?? row.settings.worktrees,
                    autoLaunch: {
                      reviewer: patch.autoLaunch?.reviewer ?? row.settings.autoLaunch.reviewer,
                      worker: patch.autoLaunch?.worker ?? row.settings.autoLaunch.worker,
                    },
                  },
                }
              : row,
          ),
        );
      }}
    />
  );
}

function SettingsDemo({ initial }: { initial: SettingsView }) {
  const [settings, setSettings] = useState(initial);
  const [theme, setTheme] = useState<Theme>(readTheme);
  return (
    <SettingsPage
      settings={settings}
      theme={theme}
      onThemeChange={(next) => {
        applyTheme(next);
        setTheme(next);
      }}
      onHerdrChange={async (enabled) => {
        await pause();
        setSettings((view) => ({ ...view, config: { ...view.config, herdr: { enabled } } }));
      }}
      onLaunchersChange={async (launchers: Launcher[]) => {
        await pause();
        setSettings((view) => ({ ...view, config: { ...view.config, launchers } }));
      }}
    />
  );
}
