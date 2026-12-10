import { settingsViewSchema } from "@fctry/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { noHerdrSettingsFixture, settingsFixture } from "./fixtures.ts";
import { HERDR_MISSING, httpMcpConfig, parseLaunchers, SettingsPage } from "./SettingsPage.tsx";

afterEach(cleanup);

function renderSettings(
  settings = settingsFixture,
  overrides: { onHerdrChange?: () => void } = {},
) {
  return render(
    <SettingsPage
      settings={settings}
      onHerdrChange={overrides.onHerdrChange ?? (() => undefined)}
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
    render(
      <SettingsPage
        settings={noHerdrSettingsFixture}
        onHerdrChange={() => undefined}
        onLaunchersChange={onLaunchersChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove launcher Review" }));
    fireEvent.click(screen.getByRole("button", { name: "Save launchers" }));
    expect(onLaunchersChange).toHaveBeenCalledWith([
      { id: "start", title: "Start", prompt: "/fctry:start {task.id}" },
      { id: "continue", title: "Continue", prompt: "/fctry:continue {task.id}" },
    ]);

    await waitFor(() => {
      expect(screen.getByText("Launchers saved.")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Add launcher" }));
    fireEvent.click(screen.getByRole("button", { name: "Save launchers" }));
    expect(onLaunchersChange).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toContain("Launcher 3, id:");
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
