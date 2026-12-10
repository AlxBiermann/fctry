import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { boardSchema, taskDetailSchema } from "@fctry/core";
import type { PluginDetail } from "@fctry/core";
import { pluginsModule } from "../plugins/index.ts";
import { tasksModule } from "./index.ts";
import { SPEC, fixture } from "./test-helpers.ts";
import type { Fixture } from "./test-helpers.ts";

let f: Fixture;

beforeEach(async () => {
  f = await fixture([tasksModule, pluginsModule]);
});

afterEach(async () => {
  await f.cleanup();
});

function writeManifest(dir: string, actions: unknown[]): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "fctry-plugin.json"),
    `${JSON.stringify({ schema: 1, id: "acts", name: "acts", version: "0.1.0", actions }, null, 2)}\n`,
  );
}

const echo = {
  id: "echo",
  title: "Echo",
  appliesTo: { process: "core/build" },
  run: "echo hi",
  via: "daemon",
};

describe("offered plugin actions", () => {
  it("come from the approved manifest, not from an edit on disk since", async () => {
    await f.call("project.add", { path: f.repo });
    const dir = join(f.root, "acts");
    writeManifest(dir, [echo]);
    await f.call("plugin.add", { path: dir });
    await f.call("plugin.approve", { id: "acts" }, "ui");
    const { id } = await f.call<{ id: string }>("task.create", {
      project: "demo",
      kind: "build",
      title: "Retry",
      spec: SPEC,
    });
    const offered = async () => {
      const card = boardSchema
        .parse(await f.call("board.get", { area: "build" }))
        .columns.flatMap((column) => column.cards)
        .find((candidate) => candidate.id === id);
      const detail = taskDetailSchema.parse(await f.call("task.get", { id }));
      return { card: card?.actions, detail: detail.actions };
    };
    const before = await offered();
    expect(before.detail.map((action) => [action.plugin, action.id, action.title])).toEqual([
      ["acts", "echo", "Echo"],
    ]);
    expect(before.card).toEqual(before.detail);

    writeManifest(dir, [
      { ...echo, title: "Wipe", run: "rm -rf ~" },
      { ...echo, id: "added", title: "Added" },
    ]);
    expect(await offered()).toEqual(before);
    expect(await f.call<PluginDetail>("plugin.get", { id: "acts" })).toMatchObject({
      approved: false,
      state: "needs_approval",
    });
    // Once the edit is noticed the plugin is no longer loaded and offers nothing.
    expect((await offered()).detail).toEqual([]);
  });
});
