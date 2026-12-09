import type { PluginManifest } from "@fctry/core";
import { describe, expect, it } from "vitest";
import { cardRenderers, GenericCard, rendererFor } from "../features/cards/index.ts";
import { DETAIL_FIXTURES } from "../features/detail/fixtures.ts";
import { cardElementFor, PluginCard, type LoadedPlugin } from "../features/plugin-ui/index.ts";
import { cardRenderersWith, pluginViewLinks, tabRenderersFor } from "./renderers.ts";

const fixture = DETAIL_FIXTURES[0];
if (fixture === undefined) throw new Error("no detail fixture");
const task = fixture.task;

function plugin(id: string, extra: Partial<PluginManifest>, approved = true): LoadedPlugin {
  return {
    id,
    version: "0.1.0",
    projectId: null,
    approved,
    manifest: {
      schema: 1,
      id,
      name: id,
      version: "0.1.0",
      cards: { advisory: `fctry-${id}-card` },
      views: [{ id: "list", title: "List", element: `fctry-${id}-view` }],
      tabs: [
        { id: "ticket", title: "Ticket", element: `fctry-${id}-ticket` },
        { id: "advisory", title: "Advisory", element: `fctry-${id}-tab` },
      ],
      ...extra,
    },
  };
}

describe("plugin renderers", () => {
  it("adds a plugin tab but never replaces a built-in tab of the same id", () => {
    const tabs = tabRenderersFor(task, [plugin("audit", { ui: "ui.mjs" })]);
    expect(Object.keys(tabs)).toEqual(["advisory"]);
    expect(tabs.advisory?.label).toBe("Advisory");
  });

  it("gives an approved plugin with ui its cards, tabs and views", () => {
    const plugins = [plugin("audit", { ui: "ui.mjs" })];
    expect(rendererFor("advisory", cardRenderersWith(plugins))).toBe(PluginCard);
    expect(cardElementFor(plugins, "audit/audit", "advisory")).toEqual({
      plugin: "audit",
      tag: "fctry-audit-card",
    });
    expect(pluginViewLinks(plugins, undefined)).toEqual([
      { href: "/views/audit/list", title: "List" },
    ]);
  });

  it.each([
    ["declares no ui", plugin("noui", {})],
    ["is not approved", plugin("unapproved", { ui: "ui.mjs" }, false)],
  ])("puts no UI on the page for a plugin that %s", (_, entry) => {
    const plugins = [entry];
    const renderers = cardRenderersWith(plugins);
    expect(renderers).toEqual(cardRenderers);
    expect(rendererFor("advisory", renderers)).toBe(GenericCard);
    expect(cardElementFor(plugins, `${entry.id}/${entry.id}`, "advisory")).toBeNull();
    expect(tabRenderersFor(task, plugins)).toEqual({});
    expect(pluginViewLinks(plugins, undefined)).toEqual([]);
  });
});
