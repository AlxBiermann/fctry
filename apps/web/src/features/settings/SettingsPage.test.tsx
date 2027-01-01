import {
  releaseStatusSchema,
  settingsViewSchema,
  type Launcher,
  type ReleaseStatus,
  type SettingsView,
} from "@fctry/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { noHerdrSettingsFixture, releaseFixture, settingsFixture } from "./fixtures.ts";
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
  overrides: {
    onReviewRoundsChange?: (rounds: number) => void;
    onHerdrChange?: () => void;
    onHerdrClientChange?: () => void;
    release?: ReleaseStatus | null;
    onUpdateCheckChange?: (enabled: boolean) => void;
    onCheckNow?: () => Promise<ReleaseStatus>;
  } = {},
) {
  return render(
    <SettingsPage
      settings={settings}
      onReviewRoundsChange={overrides.onReviewRoundsChange ?? (() => undefined)}
      onHerdrChange={overrides.onHerdrChange ?? (() => undefined)}
      onHerdrClientChange={overrides.onHerdrClientChange ?? (() => undefined)}
      onLaunchersChange={() => undefined}
      release={overrides.release ?? null}
      onUpdateCheckChange={overrides.onUpdateCheckChange ?? (() => undefined)}
      onCheckNow={overrides.onCheckNow ?? (() => Promise.resolve(releaseFixture))}
      copy={() => Promise.resolve()}
    />,
  );
}

describe("SettingsPage", () => {
  it("the fixtures parse with the core schema", () => {
    expect(() => settingsViewSchema.parse(settingsFixture)).not.toThrow();
    expect(() => settingsViewSchema.parse(noHerdrSettingsFixture)).not.toThrow();
    expect(() => releaseStatusSchema.parse(releaseFixture)).not.toThrow();
  });

  it("saves only positive whole review limits", () => {
    const onReviewRoundsChange = vi.fn();
    renderSettings(settingsFixture, { onReviewRoundsChange });
    const input = screen.getByRole("spinbutton", { name: "Maximum review rounds" });
    const save = screen.getByRole("button", { name: "Save review rounds" });
    for (const value of ["", "0", "1.5"]) {
      fireEvent.change(input, { target: { value } });
      expect(save.hasAttribute("disabled")).toBe(true);
    }
    fireEvent.change(input, { target: { value: "4" } });
    fireEvent.click(save);
    expect(onReviewRoundsChange).toHaveBeenCalledWith(4);
  });

  it("offers the update command when a newer release exists", () => {
    renderSettings(settingsFixture, { release: releaseFixture });
    expect(screen.getByText("Update to 0.2.0")).toBeTruthy();
    expect(screen.getByText("fctry update")).toBeTruthy();
  });

  it("says the newest release is not checked without an answer, and offers no command", () => {
    renderSettings(settingsFixture, { release: null });
    expect(screen.getByText("not checked")).toBeTruthy();
    expect(screen.queryByText("fctry update")).toBeNull();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
  });

  it("checks now and says whether the registry answered", async () => {
    const answered = { ...releaseFixture, checkedAt: "2026-12-11T10:00:00.000Z" };
    const onCheckNow = vi.fn(() => Promise.resolve(answered));
    renderSettings(settingsFixture, { release: releaseFixture, onCheckNow });
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(onCheckNow).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.getByText("Checked just now.")).toBeTruthy();
    });
    cleanup();

    // The registry stayed silent: the daemon kept its last answer and its time.
    renderSettings(settingsFixture, {
      release: releaseFixture,
      onCheckNow: () => Promise.resolve(releaseFixture),
    });
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    await waitFor(() => {
      expect(screen.getByText("The npm registry did not answer. Try again later.")).toBeTruthy();
    });
  });

  it("offers no check while the release check is off", () => {
    renderSettings(settingsFixture, {
      release: { ...releaseFixture, latest: null, checkedAt: null, checking: false },
    });
    expect(screen.getByText("never")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
  });

  it("turns the release check off through its switch", () => {
    const onUpdateCheckChange = vi.fn();
    renderSettings(settingsFixture, { onUpdateCheckChange });
    fireEvent.click(screen.getByRole("switch", { name: "Check for new releases" }));
    expect(onUpdateCheckChange).toHaveBeenCalledWith(false);
  });

  it("links to the inactive herdr plugin without showing a second activation switch or probing a client", () => {
    renderSettings({ ...settingsFixture, herdrPlugin: false });
    expect(screen.queryByRole("switch", { name: /herdr/ })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Client" })).toBeNull();
    expect(screen.getByRole("link", { name: "Review herdr plugin" }).getAttribute("href")).toBe(
      "/plugins/herdr",
    );
    expect(screen.queryByText(HERDR_MISSING)).toBeNull();
  });

  it("disables the herdr toggle with its sentence when herdr is not on PATH", () => {
    const onHerdrChange = vi.fn();
    renderSettings(noHerdrSettingsFixture, { onHerdrChange });
    const toggle = screen.getByRole("switch", { name: "Use herdr for unassigned roles" });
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
    const toggle = screen.getByRole("switch", { name: "Use herdr for unassigned roles" });
    expect((toggle as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByText(HERDR_MISSING)).toBeNull();
    fireEvent.click(toggle);
    expect(onHerdrChange).toHaveBeenCalledWith(false);
  });

  it("can clear a saved default if the herdr client was removed", () => {
    const onHerdrChange = vi.fn();
    renderSettings(
      { ...settingsFixture, herdrPlugin: true, herdr: { available: false, version: null } },
      { onHerdrChange },
    );
    const toggle = screen.getByRole<HTMLInputElement>("switch", {
      name: "Use herdr for unassigned roles",
    });
    expect(toggle.checked).toBe(true);
    expect(toggle.disabled).toBe(false);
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
      name: "Use herdr for unassigned roles",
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
        onReviewRoundsChange={() => undefined}
        onHerdrChange={() => undefined}
        onHerdrClientChange={() => undefined}
        onLaunchersChange={() => undefined}
        release={null}
        onUpdateCheckChange={() => undefined}
        onCheckNow={() => Promise.resolve(releaseFixture)}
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
        onReviewRoundsChange={() => undefined}
        onHerdrChange={() => undefined}
        onHerdrClientChange={() => undefined}
        onLaunchersChange={onLaunchersChange}
        release={null}
        onUpdateCheckChange={() => undefined}
        onCheckNow={() => Promise.resolve(releaseFixture)}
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
        onReviewRoundsChange={() => undefined}
        onHerdrChange={() => undefined}
        onHerdrClientChange={() => undefined}
        onLaunchersChange={() => undefined}
        release={null}
        onUpdateCheckChange={() => undefined}
        onCheckNow={() => Promise.resolve(releaseFixture)}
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
