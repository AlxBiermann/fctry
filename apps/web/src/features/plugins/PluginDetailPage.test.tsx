import { pluginDetailSchema, pluginSummarySchema } from "@fctry/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  brokenPluginFixture,
  corePluginFixture,
  dependabotPluginFixture,
  docsPluginFixture,
  pluginDetailFixtures,
  pluginListFixture,
} from "./fixtures.ts";
import { PluginDetailPage, pluginActions } from "./PluginDetailPage.tsx";
import { PluginsPage, pluginStateText } from "./PluginsPage.tsx";

afterEach(cleanup);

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
    ]);
    render(<PluginsPage plugins={pluginListFixture} />);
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
    // An approved plugin whose code changed is disabled with approved reset: approve again.
    expect(
      pluginActions({ ...dependabotPluginFixture, state: "disabled", approved: false }).primary,
    ).toBe("approve");
    expect(pluginActions({ ...dependabotPluginFixture, state: "enabled", enabled: true })).toEqual({
      primary: null,
      secondary: ["disable", "reload"],
    });
  });

  it("lists every file with size and sha256 before approval", () => {
    const onAction = vi.fn();
    render(<PluginDetailPage plugin={dependabotPluginFixture} onAction={onAction} />);
    for (const file of dependabotPluginFixture.files) {
      expect(screen.getByText(file.path)).toBeTruthy();
    }
    expect(screen.getAllByText(dependabotPluginFixture.files[1]?.sha256 ?? "")).toHaveLength(1);
    expect(screen.getByText("3.5 kB")).toBeTruthy();
    const others = screen.getByText("3 other files").closest("details");
    expect(others?.open).toBe(false);
    expect(others?.textContent).toContain("hooks/notify.mjs");
    fireEvent.click(screen.getByRole("button", { name: "Approve and enable" }));
    expect(onAction).toHaveBeenCalledWith("approve");
  });
});
