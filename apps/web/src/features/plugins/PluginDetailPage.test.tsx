import { pluginDetailSchema, pluginSummarySchema, type PluginDetail } from "@fctry/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { projectsFixture } from "../projects/fixtures.ts";
import {
  brokenPluginFixture,
  corePluginFixture,
  dependabotPluginFixture,
  docsPluginFixture,
  notifyPluginFixture,
  pluginDetailFixtures,
  pluginListFixture,
} from "./fixtures.ts";
import {
  declarations,
  PluginDetailPage,
  pluginActionLabel,
  pluginActions,
  TRUST_SENTENCE,
  type PluginDetailPageProps,
} from "./PluginDetailPage.tsx";
import { fieldProblems } from "./PluginSettingsForm.tsx";
import { PluginsPage, pluginStateText, type PluginsPageProps } from "./PluginsPage.tsx";

afterEach(cleanup);

function renderDetail(plugin: PluginDetail, props: Partial<PluginDetailPageProps> = {}) {
  return render(
    <PluginDetailPage
      plugin={plugin}
      onAction={() => undefined}
      onRemove={() => undefined}
      readFile={(path) => Promise.resolve({ path, text: "", truncated: false, binary: false })}
      onRunJob={() => undefined}
      {...props}
    />,
  );
}

function renderList(props: Partial<PluginsPageProps> = {}) {
  return render(
    <PluginsPage
      plugins={pluginListFixture}
      projects={projectsFixture}
      onAdd={() => undefined}
      {...props}
    />,
  );
}

describe("plugin pages", () => {
  it("identifies manual agent actions by their launcher", () => {
    renderDetail(
      pluginDetailSchema.parse({
        ...corePluginFixture,
        manifest: {
          ...corePluginFixture.manifest,
          actions: [
            {
              id: "review-changes",
              title: "Review changes",
              appliesTo: { process: "core/build", stages: ["reviewing"] },
              run: "review",
              via: "agent",
            },
          ],
        },
      }),
    );
    const table = screen.getByRole("table", { name: "Actions" });
    expect(within(table).getByText("Agent runtime")).toBeTruthy();
    expect(within(table).getByText("review")).toBeTruthy();
    expect(screen.getByText("1 action starts an agent on a task after you confirm.")).toBeTruthy();
    expect(screen.queryByText(/1 action runs a command/)).toBeNull();
    expect(screen.getByText(/You confirm each start on the task/)).toBeTruthy();
  });

  it("explains an agent runtime before approval and links to roles for its project when enabled", () => {
    const plugin = pluginDetailSchema.parse({
      ...notifyPluginFixture,
      projectId: "demo",
      scope: "project",
      state: "needs_approval",
      enabled: false,
      approved: false,
      manifest: {
        ...notifyPluginFixture.manifest,
        server: "server.mjs",
        agentRuntime: { fields: [{ key: "lane", label: "Lane" }] },
      },
    });
    renderDetail(plugin);
    expect(screen.getByText(/Adds an agent runtime/)).toBeTruthy();
    expect(screen.getByText(/Role settings include Lane/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Assign roles/ })).toBeNull();
    cleanup();
    const onAction = vi.fn();
    renderDetail({ ...plugin, state: "enabled", enabled: true, approved: true }, { onAction });
    expect(screen.getByRole("link", { name: /Assign roles/ }).getAttribute("href")).toBe(
      "/settings/agents?project=demo",
    );
    fireEvent.click(screen.getByRole("button", { name: "Disable plugin" }));
    expect(onAction).toHaveBeenCalledWith("disable");
  });

  it("the fixtures parse with the core schemas", () => {
    for (const plugin of pluginDetailFixtures) pluginDetailSchema.parse(plugin);
    for (const plugin of pluginListFixture) pluginSummarySchema.parse(plugin);
  });

  it("names each state as the spec words it", () => {
    expect(pluginListFixture.map(pluginStateText)).toEqual([
      "enabled",
      "needs approval",
      "disabled",
      "error: fctry-plugin.json: views.0.element: must start with fctry-release-notes-",
      "enabled",
    ]);
    renderList();
    expect(screen.getByRole("link", { name: "Dependabot maintenance" }).getAttribute("href")).toBe(
      "/plugins/dependabot",
    );
  });

  it("sets a state in the hold colour for a failure or a withdrawn approval, not for a new plugin", () => {
    renderList({
      plugins: [
        { ...dependabotPluginFixture, id: "fresh", name: "Fresh", approvalReason: null },
        dependabotPluginFixture,
        docsPluginFixture,
        brokenPluginFixture,
      ],
    });
    const states = screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.querySelector("td:last-child > span"));
    expect(states.map((state) => [state?.textContent, state?.hasAttribute("data-hold")])).toEqual([
      ["needs approval", false],
      ["needs approval", true],
      ["disabled", false],
      [`error: ${String(brokenPluginFixture.error)}`, true],
    ]);
  });

  it("offers the action that fits the state", () => {
    expect(pluginActions(dependabotPluginFixture)).toEqual({ primary: "approve", secondary: [] });
    expect(pluginActions(docsPluginFixture)).toEqual({ primary: "enable", secondary: [] });
    expect(pluginActions(corePluginFixture)).toEqual({ primary: null, secondary: ["reload"] });
    expect(pluginActions(brokenPluginFixture)).toEqual({
      primary: "reload",
      secondary: ["disable"],
    });
    // A disabled plugin whose approval was reset: approve again.
    expect(
      pluginActions({ ...dependabotPluginFixture, state: "disabled", approved: false }).primary,
    ).toBe("approve");
    expect(
      pluginActions({
        ...dependabotPluginFixture,
        state: "enabled",
        enabled: true,
        approved: true,
      }),
    ).toEqual({ primary: null, secondary: ["disable", "reload"] });
    // An enabled plugin whose files changed stays enabled and waits for approval again.
    const changed = {
      ...dependabotPluginFixture,
      state: "needs_approval" as const,
      enabled: true,
      approved: false,
    };
    expect(pluginActions(changed)).toEqual({ primary: "approve", secondary: ["disable"] });
    expect(pluginActionLabel("approve", changed)).toBe("Approve");
    expect(pluginActionLabel("approve", dependabotPluginFixture)).toBe("Approve and enable");
  });

  it("says why approval is needed, what the code may do, and what the manifest declares", () => {
    const onAction = vi.fn();
    renderDetail(dependabotPluginFixture, { onAction });
    expect(
      screen.getByText(
        /This plugin waits for your approval before it runs\. Changed since approval/,
      ),
    ).toBeTruthy();
    expect(screen.getAllByText(new RegExp(TRUST_SENTENCE.slice(0, 40))).length).toBeGreaterThan(0);
    const declared = within(screen.getByRole("region", { name: "What it declares" }));
    expect(declared.getAllByRole("listitem").map((item) => item.textContent)).toEqual(
      dependabotPluginFixture.manifest === null
        ? []
        : declarations(dependabotPluginFixture.manifest, 1),
    );
    expect(declared.getByText("Server code: server.mjs runs in the daemon.")).toBeTruthy();
    expect(declared.getByText("1 hook runs a command on events.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve and enable" }));
    expect(onAction).toHaveBeenCalledWith("approve");
  });

  it("lists every file with size and sha256, and marks one the approval does not cover", () => {
    renderDetail(dependabotPluginFixture);
    for (const file of dependabotPluginFixture.files) {
      expect(screen.getByText(file.path)).toBeTruthy();
    }
    expect(screen.getAllByText(dependabotPluginFixture.files[1]?.sha256 ?? "")).toHaveLength(1);
    expect(screen.getByText("3.5 kB")).toBeTruthy();
    expect(screen.getAllByText(/Not covered by the approval/)).toHaveLength(1);
  });

  it("opens a file read-only on its own machine panel, and says when it is binary", async () => {
    const readFile = vi.fn((path: string) =>
      Promise.resolve(
        path === "vendor/advisories.db"
          ? { path, text: "", truncated: false, binary: true }
          : { path, text: "export function start() {}", truncated: true, binary: false },
      ),
    );
    renderDetail(dependabotPluginFixture, { readFile });
    const show = screen.getByRole("button", { name: "Show server.mjs" });
    expect(show.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(show);
    expect(readFile).toHaveBeenCalledWith("server.mjs");
    const panel = await screen.findByRole("region", { name: "server.mjs" });
    expect(panel.textContent).toBe("export function start() {}");
    expect(screen.getByText("cut at 262.1 kB")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide server.mjs" }));
    expect(screen.queryByRole("region", { name: "server.mjs" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show vendor/advisories.db" }));
    expect(await screen.findByText("This is a binary file. It is not shown as text.")).toBeTruthy();
  });

  it("splits a refusal into field lines and the rest", () => {
    expect(
      fieldProblems("invalid_input: settings refused\nlabel: too long\nother: x", ["label"]),
    ).toEqual({
      byKey: { label: "too long" },
      rest: ["invalid_input: settings refused", "other: x"],
    });
  });

  it("lists scheduled jobs with their last error and runs one now", () => {
    const onRunJob = vi.fn();
    renderDetail(dependabotPluginFixture, { onRunJob });
    const jobs = within(screen.getByRole("region", { name: "Scheduled jobs" }));
    expect(jobs.getByText("every 30 min")).toBeTruthy();
    expect(jobs.getByText("GitHub answered 401: Bad credentials")).toBeTruthy();
    fireEvent.click(jobs.getByRole("button", { name: "Run sync now" }));
    expect(onRunJob).toHaveBeenCalledWith("sync");
  });

  it("links to the settings page instead of showing settings and buttons", () => {
    renderDetail(notifyPluginFixture);
    expect(screen.getByRole("link", { name: "Open in Settings" }).getAttribute("href")).toBe(
      "/settings/plugins/notify",
    );
    expect(screen.queryByRole("region", { name: "Settings" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send test notification" })).toBeNull();
    const declared = within(screen.getByRole("region", { name: "What it declares" }));
    expect(
      declared.getByText(
        "2 buttons run a command of the plugin when you click it on the plugin's settings page.",
      ),
    ).toBeTruthy();
    cleanup();
    renderDetail(docsPluginFixture);
    expect(screen.queryByRole("link", { name: "Open in Settings" })).toBeNull();
  });

  it("removes a plugin after a confirmation that keeps its directory, never the built-in one", () => {
    const onRemove = vi.fn();
    renderDetail(docsPluginFixture, { onRemove });
    fireEvent.click(screen.getByRole("button", { name: "More plugin actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove plugin" }));
    const dialog = screen.getByRole("dialog", { name: "Remove Docs upkeep?" });
    expect(dialog.textContent).toContain("/Users/you/.fctry/plugins/docs stays on disk");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove plugin" }));
    expect(onRemove).toHaveBeenCalledOnce();
    cleanup();
    renderDetail(corePluginFixture);
    fireEvent.click(screen.getByRole("button", { name: "More plugin actions" }));
    expect(screen.queryByRole("button", { name: "Remove plugin" })).toBeNull();
  });

  it("adds a plugin from an absolute path, for every project or for one", async () => {
    const onAdd = vi.fn<PluginsPageProps["onAdd"]>(() =>
      Promise.reject(new Error("path: /tmp/p has no fctry-plugin.json")),
    );
    renderList({ onAdd });
    fireEvent.click(screen.getByRole("button", { name: "Add plugin from path" }));
    const path = screen.getByLabelText("Path");
    fireEvent.change(path, { target: { value: "plugins/p" } });
    fireEvent.click(screen.getByRole("button", { name: "Add plugin" }));
    expect(screen.getByText("Enter an absolute path, such as /Users/you/src/app.")).toBeTruthy();
    expect(onAdd).not.toHaveBeenCalled();

    fireEvent.change(path, { target: { value: "/tmp/p" } });
    fireEvent.change(screen.getByLabelText("For"), { target: { value: "aletha" } });
    fireEvent.click(screen.getByRole("button", { name: "Add plugin" }));
    expect(onAdd).toHaveBeenCalledWith({ path: "/tmp/p", scope: "project", project: "aletha" });
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe("/tmp/p has no fctry-plugin.json");
    });
  });
});
