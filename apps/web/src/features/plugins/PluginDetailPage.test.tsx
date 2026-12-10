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
      projects={projectsFixture}
      onAction={() => undefined}
      onRemove={() => undefined}
      readFile={(path) => Promise.resolve({ path, text: "", truncated: false, binary: false })}
      onConfigure={() => undefined}
      onRunJob={() => undefined}
      onRunButton={() => Promise.resolve(null)}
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

  it("saves only changed settings, checks them first and shows the daemon's refusal at the field", async () => {
    const onConfigure = vi.fn<PluginDetailPageProps["onConfigure"]>(() =>
      Promise.reject(new Error("intervalMinutes: 45 is too often for GitHub")),
    );
    renderDetail(dependabotPluginFixture, { onConfigure });
    const form = within(screen.getByRole("form", { name: "Settings of Dependabot maintenance" }));
    const interval = form.getByLabelText<HTMLInputElement>("Sync interval");
    expect(interval.value).toBe("30");
    expect(form.getByLabelText<HTMLInputElement>("Merge patch updates").checked).toBe(true);
    // A secret only says whether it is set.
    expect(form.getByText(/^Set\. Type a new value to replace it\./)).toBeTruthy();
    expect(form.getByLabelText<HTMLInputElement>("GitHub token").value).toBe("");

    fireEvent.change(interval, { target: { value: "3" } });
    fireEvent.click(form.getByRole("button", { name: "Save settings" }));
    expect(onConfigure).not.toHaveBeenCalled();
    expect(form.getByText("must be at least 5")).toBeTruthy();

    fireEvent.change(interval, { target: { value: "45" } });
    fireEvent.click(form.getByRole("button", { name: "Clear GitHub token" }));
    fireEvent.click(form.getByRole("button", { name: "Save settings" }));
    expect(onConfigure).toHaveBeenCalledWith({ intervalMinutes: 45, token: null }, undefined);
    await waitFor(() => {
      expect(form.getByText("45 is too often for GitHub")).toBeTruthy();
    });
    expect(interval.getAttribute("aria-invalid")).toBe("true");
  });

  it("keeps per-project settings per chosen project", () => {
    const onConfigure = vi.fn();
    renderDetail(dependabotPluginFixture, { onConfigure });
    expect(screen.getByLabelText<HTMLInputElement>("Label").value).toBe("dependencies");
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "fctry" } });
    const form = within(
      screen.getByRole("form", { name: "Settings of Dependabot maintenance for fctry" }),
    );
    expect(form.getByLabelText<HTMLInputElement>("Label").value).toBe("");
    fireEvent.change(form.getByLabelText("Label"), { target: { value: " deps " } });
    fireEvent.click(form.getByRole("button", { name: "Save settings" }));
    expect(onConfigure).toHaveBeenCalledWith({ label: "deps" }, "fctry");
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

  it("runs a button's command as a human and shows its message, Done. or the error", async () => {
    const onRunButton = vi
      .fn<PluginDetailPageProps["onRunButton"]>()
      .mockResolvedValueOnce({ delivery: "osascript", message: "Sent through osascript." })
      .mockResolvedValueOnce({ delivery: "osascript" })
      .mockRejectedValueOnce(new Error("No delivery tool was found on this machine (linux)."));
    renderDetail(notifyPluginFixture, { onRunButton });
    const settings = within(screen.getByRole("region", { name: "Settings" }));
    expect(settings.getByText("Ignores the sources and quiet hours.")).toBeTruthy();
    const button = settings.getByRole("button", { name: "Send test notification" });
    expect(button.getAttribute("aria-describedby")).not.toBeNull();
    const item = button.closest("li");
    if (item === null) throw new Error("the button is not in a list item");
    const row = within(item);

    fireEvent.click(button);
    expect(onRunButton).toHaveBeenCalledWith("notify.test");
    await waitFor(() => {
      expect(row.getByRole("status").textContent).toBe("Sent through osascript.");
    });
    fireEvent.click(button);
    await waitFor(() => {
      expect(row.getByRole("status").textContent).toBe("Done.");
    });
    fireEvent.click(button);
    await waitFor(() => {
      expect(row.getByRole("alert").textContent).toBe(
        "No delivery tool was found on this machine (linux).",
      );
    });
    expect(row.getByRole("status").textContent).toBe("");

    // A button whose command the server did not register stays off and says why.
    expect(settings.getByRole("button", { name: "Ping" }).hasAttribute("disabled")).toBe(true);
    expect(settings.getByText("server.mjs does not register notify.ping.")).toBeTruthy();
    const declared = within(screen.getByRole("region", { name: "What it declares" }));
    expect(
      declared.getByText("2 buttons run a command of the plugin when you click it on this page."),
    ).toBeTruthy();
  });

  it("shows buttons disabled with one reason while the plugin is not loaded", () => {
    const onRunButton = vi.fn<PluginDetailPageProps["onRunButton"]>();
    renderDetail(dependabotPluginFixture, { onRunButton });
    const settings = within(screen.getByRole("region", { name: "Settings" }));
    const button = settings.getByRole("button", { name: "Sync now" });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(settings.getAllByText("Approve the plugin to use this.")).toHaveLength(1);
    fireEvent.click(button);
    expect(onRunButton).not.toHaveBeenCalled();

    cleanup();
    // Without settings the buttons have a section of their own.
    const manifest = notifyPluginFixture.manifest;
    if (manifest === null) throw new Error("fixture has a manifest");
    renderDetail({
      ...notifyPluginFixture,
      enabled: false,
      state: "disabled",
      loadedAt: null,
      manifest: { ...manifest, settings: [] },
      buttons: notifyPluginFixture.buttons.map((one) => ({
        ...one,
        available: false,
        reason: "Enable the plugin to use this.",
      })),
    });
    expect(screen.queryByRole("region", { name: "Settings" })).toBeNull();
    const own = within(screen.getByRole("region", { name: "Commands" }));
    expect(own.getAllByText("Enable the plugin to use this.")).toHaveLength(1);
    expect(
      own.getByRole("button", { name: "Send test notification" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("removes a plugin after a confirmation that keeps its directory, never the built-in one", () => {
    const onRemove = vi.fn();
    renderDetail(docsPluginFixture, { onRemove });
    fireEvent.click(screen.getByRole("button", { name: "Remove plugin" }));
    const dialog = screen.getByRole("dialog", { name: "Remove Docs upkeep?" });
    expect(dialog.textContent).toContain("/Users/you/.fctry/plugins/docs stays on disk");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove plugin" }));
    expect(onRemove).toHaveBeenCalledOnce();
    cleanup();
    renderDetail(corePluginFixture);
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
