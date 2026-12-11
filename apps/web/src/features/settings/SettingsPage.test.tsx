import { settingsViewSchema, type Launcher, type SettingsView } from "@fctry/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { noHerdrSettingsFixture, settingsFixture } from "./fixtures.ts";
import { SettingsNav } from "./SettingsNav.tsx";
import {
  HERDR_APP_MISSING,
  HERDR_MISSING,
  httpMcpConfig,
  parseLaunchers,
  SettingsPage,
} from "./SettingsPage.tsx";

afterEach(cleanup);

describe("SettingsNav", () => {
  it("links General, Agents, Notifications and Plugins with the chosen project and marks the current one", () => {
    render(<SettingsNav current="notifications" project="aletha" />);
    const links = screen.getAllByRole("link");
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["General", "/settings?project=aletha"],
      ["Agents", "/settings/agents?project=aletha"],
      ["Notifications", "/settings/notifications?project=aletha"],
      ["Plugins", "/settings/plugins?project=aletha"],
    ]);
    expect(links.map((link) => link.getAttribute("aria-current"))).toEqual([
      null,
      null,
      "page",
      null,
    ]);
  });
});

function withLaunchers(settings: SettingsView, launchers: Launcher[]): SettingsView {
  return { ...settings, config: { ...settings.config, launchers } };
}

function renderSettings(
  settings = settingsFixture,
  overrides: { onHerdrChange?: () => void; onHerdrClientChange?: () => void } = {},
) {
  return render(
    <SettingsPage
      settings={settings}
      onHerdrChange={overrides.onHerdrChange ?? (() => undefined)}
      onHerdrClientChange={overrides.onHerdrClientChange ?? (() => undefined)}
      onLaunchersChange={() => undefined}
      copy={() => Promise.resolve()}
    />,
  );
}

describe("SettingsPage", () => {
  it("the fixtures parse with the core schema", () => {
    expect(() => settingsViewSchema.parse(settingsFixture)).not.toThrow();
    expect(() => settingsViewSchema.parse(noHerdrSettingsFixture)).not.toThrow();
  });

  it("disables the herdr toggle with its sentence when herdr is not on PATH", () => {
    const onHerdrChange = vi.fn();
    renderSettings(noHerdrSettingsFixture, { onHerdrChange });
    const toggle = screen.getByRole("switch", { name: "Use herdr to launch agents" });
    expect((toggle as HTMLInputElement).disabled).toBe(true);
    expect((toggle as HTMLInputElement).checked).toBe(false);
    const hint = document.getElementById(toggle.getAttribute("aria-describedby") ?? "");
    expect(hint?.textContent).toBe(HERDR_MISSING);
    fireEvent.click(toggle);
    expect(onHerdrChange).not.toHaveBeenCalled();
  });

  it("turns herdr off through the toggle when herdr is available", () => {
    const onHerdrChange = vi.fn();
    renderSettings(settingsFixture, { onHerdrChange });
    const toggle = screen.getByRole("switch", { name: "Use herdr to launch agents" });
    expect((toggle as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByText(HERDR_MISSING)).toBeNull();
    fireEvent.click(toggle);
    expect(onHerdrChange).toHaveBeenCalledWith(false);
  });

  it("chooses herdr-app as the client, and not a client that is missing", () => {
    const onHerdrClientChange = vi.fn();
    renderSettings(settingsFixture, { onHerdrClientChange });
    fireEvent.change(screen.getByRole("combobox", { name: "Client" }), {
      target: { value: "herdr-app" },
    });
    expect(onHerdrClientChange).toHaveBeenCalledWith("herdr-app");

    cleanup();
    renderSettings({ ...settingsFixture, herdrApp: { available: false, version: null } });
    const option = screen.getByRole<HTMLOptionElement>("option", { name: /^herdr-app/ });
    expect(option.disabled).toBe(true);
    expect(option.textContent).toContain("not on PATH");
  });

  it("judges the toggle by the chosen client", () => {
    renderSettings({
      ...settingsFixture,
      config: { ...settingsFixture.config, herdr: { enabled: true, client: "herdr-app" } },
      herdrApp: { available: false, version: null },
    });
    const toggle = screen.getByRole<HTMLInputElement>("switch", {
      name: "Use herdr to launch agents",
    });
    expect(toggle.disabled).toBe(true);
    const hint = document.getElementById(toggle.getAttribute("aria-describedby") ?? "");
    expect(hint?.textContent).toBe(HERDR_APP_MISSING);
  });

  it("leaves notifications to their own page", () => {
    renderSettings();
    expect(screen.queryByRole("heading", { name: "Notifications" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "Notify me when a task needs you" })).toBeNull();
  });

  it("shows the MCP snippet for the configured port", () => {
    renderSettings(noHerdrSettingsFixture);
    expect(httpMcpConfig(4791)).toContain('"url": "http://127.0.0.1:4791/mcp"');
    expect(screen.getByText(/127\.0\.0\.1:4791\/mcp/)).toBeTruthy();
  });

  it("copies a snippet and says so", async () => {
    const copy = vi.fn(() => Promise.resolve());
    render(
      <SettingsPage
        settings={settingsFixture}
        onHerdrChange={() => undefined}
        onHerdrClientChange={() => undefined}
        onLaunchersChange={() => undefined}
        copy={copy}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy Claude Code" }));
    expect(copy).toHaveBeenCalledWith("fctry skills install --harness claude");
    await waitFor(() => {
      expect(screen.getByText("Copied.")).toBeTruthy();
    });
  });

  it("enables Save launchers only while the launchers differ from the saved ones", () => {
    renderSettings(noHerdrSettingsFixture);
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save launchers" });
    expect(save.disabled).toBe(true);
    expect(screen.queryByText("Unsaved changes.")).toBeNull();

    const prompt = screen.getAllByRole<HTMLInputElement>("textbox", { name: "Prompt" })[0];
    if (prompt === undefined) throw new Error("no Prompt field");
    fireEvent.change(prompt, { target: { value: "/fctry:start {task.id} now" } });
    expect(save.disabled).toBe(false);
    expect(screen.getByText("Unsaved changes.").getAttribute("role")).toBe("status");

    fireEvent.change(prompt, { target: { value: "/fctry:start {task.id}" } });
    expect(save.disabled).toBe(true);
    expect(screen.queryByText("Unsaved changes.")).toBeNull();
  });

  it("saves edited launchers and refuses invalid ones", async () => {
    const onLaunchersChange = vi.fn();
    const page = (settings: SettingsView) => (
      <SettingsPage
        settings={settings}
        onHerdrChange={() => undefined}
        onHerdrClientChange={() => undefined}
        onLaunchersChange={onLaunchersChange}
      />
    );
    const { rerender } = render(page(noHerdrSettingsFixture));
    fireEvent.click(screen.getByRole("button", { name: "Remove launcher Review" }));
    fireEvent.click(screen.getByRole("button", { name: "Save launchers" }));
    const saved = [
      { id: "start", title: "Start", prompt: "/fctry:start {task.id}" },
      { id: "continue", title: "Continue", prompt: "/fctry:continue {task.id}" },
    ];
    expect(onLaunchersChange).toHaveBeenCalledWith(saved);
    // The saved launchers come back from the daemon.
    rerender(page(withLaunchers(noHerdrSettingsFixture, saved)));

    await waitFor(() => {
      expect(screen.getByText("Launchers saved.")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Add launcher" }));
    fireEvent.click(screen.getByRole("button", { name: "Save launchers" }));
    expect(onLaunchersChange).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toContain("Launcher 3, id:");
  });
});

describe("LaunchersEditor", () => {
  it("follows launchers changed elsewhere while not edited, and keeps an edited draft", () => {
    const page = (settings: SettingsView) => (
      <SettingsPage
        settings={settings}
        onHerdrChange={() => undefined}
        onHerdrClientChange={() => undefined}
        onLaunchersChange={() => undefined}
      />
    );
    const start = (title: string) => ({ id: "start", title, prompt: "/fctry:start {task.id}" });
    const { rerender } = render(page(withLaunchers(noHerdrSettingsFixture, [start("Start")])));
    const title = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Title" });
    rerender(page(withLaunchers(noHerdrSettingsFixture, [start("Start CLI")])));
    expect(title().value).toBe("Start CLI");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save launchers" }).disabled).toBe(
      true,
    );

    fireEvent.change(title(), { target: { value: "Mine" } });
    rerender(page(withLaunchers(noHerdrSettingsFixture, [start("Theirs")])));
    expect(title().value).toBe("Mine");
    expect(screen.getByText("Unsaved changes.")).toBeTruthy();
  });
});

describe("parseLaunchers", () => {
  it("drops an empty harness and refuses a repeated id", () => {
    expect(
      parseLaunchers([
        { id: "start", title: "Start", harness: " ", prompt: "/fctry:start {task.id}" },
      ]),
    ).toEqual({ launchers: [{ id: "start", title: "Start", prompt: "/fctry:start {task.id}" }] });
    expect(
      parseLaunchers([
        { id: "start", title: "Start", harness: "", prompt: "a" },
        { id: "start", title: "Again", harness: "", prompt: "b" },
      ]),
    ).toEqual({ problems: ["Launcher 2, id: start is used twice"] });
  });
});
