import { lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FctryError, definitions } from "@fctry/core";
import type { FactoryEvent } from "@fctry/core";
import { CORE_PLUGIN_DIR, fixture } from "./modules/tasks/test-helpers.ts";
import type { Fixture } from "./modules/tasks/test-helpers.ts";
import { tasksModule } from "./modules/tasks/index.ts";

let f: Fixture | null = null;

afterEach(async () => {
  await f?.cleanup();
  f = null;
});

async function error(promise: Promise<unknown>): Promise<FctryError> {
  const caught = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(caught).toBeInstanceOf(FctryError);
  return caught as FctryError;
}

describe("invoke", () => {
  it("maps bad input to invalid_input with dotted paths", async () => {
    f = await fixture();
    const failure = await error(
      f.engine.invoke(
        "review.submit",
        {
          id: "B-1",
          sessionId: "s",
          verdict: "changes-requested",
          findings: [{ severity: "fatal", file: "a.ts", line: 1, summary: "x" }],
        },
        "agent",
      ),
    );
    expect(failure.code).toBe("invalid_input");
    expect(failure.message).toMatch(/^findings\.0\.severity: /m);
  });

  it("refuses a human command from an agent and an unknown command", async () => {
    f = await fixture();
    const forbidden = await error(
      f.engine.invoke("task.resolve", { id: "B-1", action: "retry" }, "agent"),
    );
    expect(forbidden.code).toBe("forbidden_actor");
    const unknown = await error(f.engine.invoke("task.explode", {}, "cli"));
    expect(unknown.code).toBe("not_found");
  });

  it("wraps a crash as internal and records it", async () => {
    f = await fixture([
      tasksModule,
      {
        name: "crashing",
        handlers: {
          "herdr.status": () => {
            throw new TypeError("boom");
          },
        },
      },
    ]);
    const failure = await error(f.engine.invoke("herdr.status", {}, "ui"));
    expect(failure.code).toBe("internal");
    expect(f.engine.store.errors.list()).toMatchObject([{ source: "daemon", message: "boom" }]);
  });
});

describe("plugin commands", () => {
  it("notifies on register and on a removal that removed something", async () => {
    f = await fixture();
    let changes = 0;
    const stop = f.engine.commands.onChange(() => (changes += 1));
    const definition = { ...definitions["task.note"], name: "demo.ping" };
    f.engine.commands.register({ pluginId: "demo", definition, handler: () => "pong" });
    expect(changes).toBe(1);
    expect(await f.engine.invoke("demo.ping", { id: "B-1", text: "x" }, "agent")).toBe("pong");
    f.engine.commands.removePlugin("other");
    expect(changes).toBe(1);
    f.engine.commands.removePlugin("demo");
    expect(changes).toBe(2);
    stop();
    f.engine.commands.register({ pluginId: "demo", definition, handler: () => "pong" });
    expect(changes).toBe(2);
  });
});

describe("emit", () => {
  it("delivers events after the transaction commits and drops rolled-back ones", async () => {
    f = await fixture();
    const seen: FactoryEvent[] = [];
    f.engine.subscribe((event) => seen.push(event));
    const note = { projectId: null, taskId: null, type: "task.note", actor: "system" } as const;
    f.engine.store.transaction(() => {
      f?.engine.emit({ ...note, data: { text: "kept" } });
      expect(seen).toEqual([]);
    });
    expect(seen.map((event) => event.data)).toEqual([{ text: "kept" }]);
    expect(() => {
      f?.engine.store.transaction(() => {
        f?.engine.emit({ ...note, data: { text: "dropped" } });
        throw new Error("roll back");
      });
    }).toThrow("roll back");
    expect(seen).toHaveLength(1);
    expect(f.engine.store.events.list().map((event) => event.data)).toEqual([{ text: "kept" }]);
  });
});

describe("skill tree", () => {
  it("copies the core skills as files and rewrites only on change", async () => {
    f = await fixture();
    const target = join(f.home, "run", "skills", "core", "build", "SKILL.md");
    expect(lstatSync(target).isFile()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe(
      readFileSync(join(CORE_PLUGIN_DIR, "skills", "build", "SKILL.md"), "utf8"),
    );
    expect(await f.engine.skills.rebuild()).toEqual({ changed: false });
  });

  it("copies a symlinked file of an enabled plugin as a regular file and notifies", async () => {
    f = await fixture();
    const plugin = join(f.root, "demo-plugin");
    mkdirSync(join(plugin, "skills", "hello"), { recursive: true });
    writeFileSync(join(f.root, "real.md"), "---\nname: hello\ndescription: Hi\n---\n");
    symlinkSync(join(f.root, "real.md"), join(plugin, "skills", "hello", "SKILL.md"));
    f.engine.store.plugins.upsert({
      id: "demo",
      scope: "global",
      projectId: null,
      path: plugin,
      version: "0.1.0",
      enabled: true,
      approved: true,
      state: "enabled",
      error: null,
      loadedAt: null,
    });
    let notified = 0;
    f.engine.skills.onChange(() => (notified += 1));
    expect(await f.engine.skills.rebuild()).toEqual({ changed: true });
    const copied = join(f.home, "run", "skills", "demo", "hello", "SKILL.md");
    expect(lstatSync(copied).isSymbolicLink()).toBe(false);
    expect(lstatSync(copied).isFile()).toBe(true);
    expect(notified).toBe(1);
    const listed = (await f.engine.invoke("skill.list", {}, "agent")) as { uri: string }[];
    expect(listed.map((skill) => skill.uri)).toContain("skill://demo/hello/SKILL.md");
    const read = (await f.engine.invoke(
      "skill.read",
      { uri: "skill://core/build/SKILL.md" },
      "agent",
    )) as { text: string };
    expect(read.text).toContain("name: build");
    const outside = await error(
      f.engine.invoke("skill.read", { uri: "skill://core/build/../../../fctry.db" }, "agent"),
    );
    expect(outside.code).toBe("not_found");
  });
});
