import type { PluginDetail, PluginManifest } from "@fctry/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { projectsFixture } from "../projects/fixtures.ts";
import {
  dependabotPluginFixture,
  docsPluginFixture,
  notifyPluginFixture,
} from "../plugins/fixtures.ts";
import { hasSettingsPage } from "../plugins/settingsPage.ts";
import { PluginSettingsPage, type PluginSettingsPageProps } from "./PluginSettingsPage.tsx";

afterEach(cleanup);

const LISTED = [notifyPluginFixture, dependabotPluginFixture];

function renderPage(plugin: PluginDetail | null, props: Partial<PluginSettingsPageProps> = {}) {
  return render(
    <PluginSettingsPage
      plugins={LISTED}
      plugin={plugin}
      projects={projectsFixture}
      onConfigure={() => undefined}
      onRunButton={() => Promise.resolve(null)}
      {...props}
    />,
  );
}

function manifestOf(plugin: PluginDetail): PluginManifest {
  if (plugin.manifest === null) throw new Error("fixture has a manifest");
  return plugin.manifest;
}

describe("PluginSettingsPage", () => {
  it("offers a settings page for settings, buttons or an own element, and nothing else", () => {
    const base = { ...manifestOf(docsPluginFixture) };
    delete base.settings;
    delete base.buttons;
    delete base.settingsPage;
    expect(hasSettingsPage(base)).toBe(false);
    expect(hasSettingsPage({ ...base, settings: [] })).toBe(false);
    expect(
      hasSettingsPage({
        ...base,
        settings: [{ key: "paused", type: "boolean", label: "Paused tasks" }],
      }),
    ).toBe(true);
    expect(
      hasSettingsPage({ ...base, buttons: [{ command: "docs.sync", title: "Sync now" }] }),
    ).toBe(true);
    expect(hasSettingsPage({ ...base, settingsPage: { element: "fctry-docs-settings" } })).toBe(
      true,
    );
  });

  it("lists every plugin with its link, marks the chosen one and names states that are not enabled", () => {
    renderPage(notifyPluginFixture, {
      plugins: [
        notifyPluginFixture,
        { id: "docs", name: "Docs upkeep", state: "disabled", approvalReason: null },
        dependabotPluginFixture,
        { id: "release-notes", name: "Release notes", state: "error", approvalReason: null },
      ],
      pluginHref: (id) => `/settings/plugins/${id}?project=aletha`,
    });
    const list = within(screen.getByRole("navigation", { name: "Plugins with settings" }));
    const links = list.getAllByRole("link");
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["Desktop notifications", "/settings/plugins/notify?project=aletha"],
      ["Docs upkeepdisabled", "/settings/plugins/docs?project=aletha"],
      ["Dependabot maintenanceneeds approval", "/settings/plugins/dependabot?project=aletha"],
      ["Release notesdid not load", "/settings/plugins/release-notes?project=aletha"],
    ]);
    expect(links.map((link) => link.getAttribute("aria-current"))).toEqual([
      "page",
      null,
      null,
      null,
    ]);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Desktop notifications");
  });

  it("renders the plugin's own element before the generated form", () => {
    renderPage(dependabotPluginFixture, {
      element: <section aria-label="Connection">Connected as @alex</section>,
    });
    const element = screen.getByRole("region", { name: "Connection" });
    const form = screen.getByRole("region", { name: "Settings" });
    expect(element.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says what to do on the plugin page while the plugin waits for approval", () => {
    renderPage(dependabotPluginFixture);
    expect(screen.getByText("This plugin waits for your approval before it runs.")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Approve it on its plugin page" }).getAttribute("href"),
    ).toBe("/plugins/dependabot");
    expect(
      screen.getByRole("link", { name: "The plugin's files and approval" }).getAttribute("href"),
    ).toBe("/plugins/dependabot");
    cleanup();
    renderPage(notifyPluginFixture);
    expect(screen.queryByText(/This plugin/)).toBeNull();
  });

  it("says when no plugin offers settings, and when the URL names none of the listed", () => {
    renderPage(null, { plugins: [] });
    expect(
      screen.getByText(/^No plugin offers settings\. A plugin that declares settings/),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "See all plugins" }).getAttribute("href")).toBe(
      "/plugins",
    );
    expect(screen.queryByRole("navigation")).toBeNull();
    cleanup();
    renderPage(null, { missing: "nope" });
    expect(screen.getByText("No plugin nope offers settings. Pick one in the list.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Plugin settings");
  });

  it("saves only changed settings, checks them first and shows the daemon's refusal at the field", async () => {
    const onConfigure = vi.fn<PluginSettingsPageProps["onConfigure"]>(() =>
      Promise.reject(new Error("intervalMinutes: 45 is too often for GitHub")),
    );
    renderPage(dependabotPluginFixture, { onConfigure });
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

  it("does not carry edits to a different plugin with the same setting keys", () => {
    const other = { ...dependabotPluginFixture, id: "another", name: "Another connector" };
    const props = {
      plugins: [dependabotPluginFixture, other],
      projects: projectsFixture,
      onConfigure: vi.fn(),
      onRunButton: () => Promise.resolve(null),
    };
    const { rerender } = renderPage(dependabotPluginFixture, props);
    fireEvent.change(screen.getByLabelText("Sync interval"), { target: { value: "45" } });
    rerender(<PluginSettingsPage {...props} plugin={other} />);
    const form = within(screen.getByRole("form", { name: "Settings of Another connector" }));
    expect(form.getByLabelText<HTMLInputElement>("Sync interval").value).toBe("30");
    fireEvent.click(form.getByRole("button", { name: "Save settings" }));
    expect(props.onConfigure).not.toHaveBeenCalled();
  });

  it("opens project permissions for the linked project and drops drafts when the sidebar changes", () => {
    const props = {
      plugins: LISTED,
      projects: projectsFixture,
      plugin: dependabotPluginFixture,
      onConfigure: vi.fn(),
      onRunButton: () => Promise.resolve(null),
    };
    const { rerender } = render(<PluginSettingsPage {...props} selectedProject="fctry" />);
    expect(screen.getByLabelText<HTMLSelectElement>("Project").value).toBe("fctry");
    fireEvent.change(screen.getByLabelText("Label"), { target: { value: "draft" } });
    rerender(<PluginSettingsPage {...props} selectedProject="aletha" />);
    expect(screen.getByLabelText<HTMLSelectElement>("Project").value).toBe("aletha");
    expect(screen.getByLabelText<HTMLInputElement>("Label").value).toBe("dependencies");
    expect(props.onConfigure).not.toHaveBeenCalled();
  });

  it("keeps per-project settings per chosen project", () => {
    const onConfigure = vi.fn();
    renderPage(dependabotPluginFixture, { onConfigure });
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

  it("runs a button's command as a human and shows its message, Done. or the error", async () => {
    const onRunButton = vi
      .fn<PluginSettingsPageProps["onRunButton"]>()
      .mockResolvedValueOnce({ delivery: "osascript", message: "Sent through osascript." })
      .mockResolvedValueOnce({ delivery: "osascript" })
      .mockRejectedValueOnce(new Error("No delivery tool was found on this machine (linux)."));
    renderPage(notifyPluginFixture, { onRunButton });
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
  });

  it("shows buttons disabled with one reason while the plugin is not loaded", () => {
    const onRunButton = vi.fn<PluginSettingsPageProps["onRunButton"]>();
    renderPage(dependabotPluginFixture, { onRunButton });
    const settings = within(screen.getByRole("region", { name: "Settings" }));
    const button = settings.getByRole("button", { name: "Sync now" });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(settings.getAllByText("Approve the plugin to use this.")).toHaveLength(1);
    fireEvent.click(button);
    expect(onRunButton).not.toHaveBeenCalled();

    cleanup();
    // Without settings the buttons have a section of their own.
    renderPage({
      ...notifyPluginFixture,
      enabled: false,
      state: "disabled",
      loadedAt: null,
      manifest: { ...manifestOf(notifyPluginFixture), settings: [] },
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
});
