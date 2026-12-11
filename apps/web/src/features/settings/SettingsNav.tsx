import { SubNav } from "./AdminLayout.tsx";

export type SettingsPageId = "general" | "agents" | "notifications" | "plugins";

/** General, Agents, Notifications and Plugins, the pages of Settings; the chosen project goes along. */
export function SettingsNav({
  current,
  project,
}: {
  current: SettingsPageId;
  project?: string | undefined;
}) {
  const query = project === undefined ? "" : `?project=${encodeURIComponent(project)}`;
  return (
    <SubNav
      label="Settings"
      items={[
        { href: `/settings${query}`, title: "General", current: current === "general" },
        { href: `/settings/agents${query}`, title: "Agents", current: current === "agents" },
        {
          href: `/settings/notifications${query}`,
          title: "Notifications",
          current: current === "notifications",
        },
        { href: `/settings/plugins${query}`, title: "Plugins", current: current === "plugins" },
      ]}
    />
  );
}
