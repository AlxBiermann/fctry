import type { PluginDetail, PluginSetting } from "@fctry/core";
import { useState } from "react";
import { Field, Select } from "../../components/index.ts";
import { PluginSettingsForm, type SaveSettings } from "./PluginSettingsForm.tsx";
import styles from "./PluginDetailPage.module.css";

export interface ProjectChoice {
  id: string;
  name: string;
}

/**
 * The settings a plugin keeps per project: a project picker and the form for the chosen one. A
 * project plugin serves only its own project; a global one every project.
 */
export function ProjectSettings({
  plugin,
  projects,
  initialProject,
  settings,
  onSave,
}: {
  plugin: PluginDetail;
  projects: readonly ProjectChoice[];
  initialProject: string | undefined;
  settings: readonly PluginSetting[];
  onSave: (values: Parameters<SaveSettings>[0], project: string) => void | Promise<void>;
}) {
  const served =
    plugin.scope === "project"
      ? projects.filter((project) => project.id === plugin.projectId)
      : projects;
  const [chosen, setChosen] = useState(initialProject);
  const project = served.find((candidate) => candidate.id === chosen) ?? served[0];
  if (project === undefined) {
    return <p className={styles.empty}>Some settings are kept per project. Add a project first.</p>;
  }
  return (
    <div className={styles.projectSettings}>
      <Field label="Project" hint="These settings are kept per project.">
        {(control) => (
          <Select
            {...control}
            value={project.id}
            onChange={(event) => {
              setChosen(event.currentTarget.value);
            }}
          >
            {served.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <PluginSettingsForm
        key={project.id}
        label={`Settings of ${plugin.name} for ${project.name}`}
        settings={settings}
        values={plugin.settings.projects[project.id] ?? {}}
        onSave={(values) => onSave(values, project.id)}
      />
    </div>
  );
}
