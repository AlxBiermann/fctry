import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config, Task } from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tasksModule } from "../tasks/index.ts";
import { SPEC, fixture } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { appClient } from "./app.ts";
import { herdrModule, pollAgents, runHerdrAction } from "./index.ts";

/**
 * A canned answer of `hc` or `herdr-app`, keyed `<bin> <first argument>`: JSON or text on stdout,
 * or an error on stderr (hc's `{error: {kind, message}}`, or raw text) with exit 1.
 */
type Canned =
  { json: unknown } | { text: string } | { error: { kind: string; message: string } | string };

const FAKE = String.raw`
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.env.FAKE_HERDR_DIR;
const [bin, ...args] = process.argv.slice(2);
appendFileSync(join(dir, "calls.jsonl"), JSON.stringify([bin, ...args]) + "\n");
const canned = JSON.parse(readFileSync(join(dir, "responses.json"), "utf8"));
const answer = canned[bin + " " + args[0]] ?? { error: "no canned answer for " + bin + " " + args.join(" ") };
if ("error" in answer) {
  process.stderr.write(typeof answer.error === "string" ? answer.error : JSON.stringify({ error: answer.error }));
  process.exit(1);
}
process.stdout.write("text" in answer ? answer.text : JSON.stringify(answer.json));
`;

const NOT_FOUND: Canned = {
  error: { kind: "not_found", message: 'no terminal "fctry-b1-w"' },
};

function terminal(state: string, status: string | null): Canned {
  return {
    json: {
      address: "t7",
      state,
      labels: { "herdr.space": "fctry-b1" },
      status: status === null ? null : { app: "claude-code", state: status },
    },
  };
}

let f: Fixture;
let fakeDir: string;
const savedPath = process.env.PATH;

function respond(answers: Record<string, Canned>): void {
  writeFileSync(join(fakeDir, "responses.json"), JSON.stringify(answers));
}

function calls(): string[][] {
  const lines = readFileSync(join(fakeDir, "calls.jsonl"), "utf8").split("\n");
  return lines.filter((line) => line !== "").map((line) => JSON.parse(line) as string[]);
}

async function buildTask(): Promise<Task> {
  await f.call("project.add", { path: f.repo });
  const created = await f.call<{ id: string }>("task.create", {
    project: "demo",
    kind: "build",
    title: "Demo",
    spec: SPEC,
  });
  const task = f.engine.store.tasks.get(created.id);
  if (task === null) throw new Error("task missing");
  return task;
}

beforeEach(async () => {
  f = await fixture([tasksModule, herdrModule]);
  fakeDir = join(f.root, "fake-herdr-app");
  mkdirSync(fakeDir);
  writeFileSync(join(fakeDir, "fake.mjs"), FAKE);
  for (const bin of ["hc", "herdr-app"]) {
    writeFileSync(
      join(fakeDir, bin),
      `#!/bin/sh\nexec "${process.execPath}" "${join(fakeDir, "fake.mjs")}" ${bin} "$@"\n`,
    );
    chmodSync(join(fakeDir, bin), 0o755);
  }
  writeFileSync(join(fakeDir, "calls.jsonl"), "");
  respond({});
  process.env.FAKE_HERDR_DIR = fakeDir;
  process.env.PATH = `${fakeDir}:${savedPath ?? ""}`;
  writeFileSync(
    join(f.home, "config.json"),
    JSON.stringify({ herdr: { enabled: true, client: "herdr-app" } }),
  );
});

afterEach(async () => {
  process.env.PATH = savedPath;
  await f.cleanup();
});

describe("herdr.launch with herdr-app", () => {
  it("starts the agent with its prompt in the task's space and records the terminal", async () => {
    const task = await buildTask();
    respond({ "hc get": NOT_FOUND, "hc run": { json: { address: "t7", state: "live" } } });
    const result = await f.call("herdr.launch", { id: task.id });
    const worktree = join(`${f.repo}-worktrees`, "B-1");
    expect(calls()).toEqual([
      ["hc", "get", "--json", "fctry-b1-w"],
      [
        "hc",
        "run",
        "--json",
        "--bg",
        "--no-parent",
        "--name",
        "fctry-b1-w",
        "--cwd",
        worktree,
        "--label",
        "herdr.space=fctry-b1",
        "--",
        "claude",
        "/fctry:start B-1",
      ],
    ]);
    expect(result).toEqual({
      name: "fctry-b1-w",
      workspace: "fctry-b1",
      pane: "t7",
      prompt: "/fctry:start B-1",
      reused: false,
    });
    expect(f.engine.store.tasks.get(task.id)?.agent).toMatchObject({
      herdrName: "fctry-b1-w",
      herdrWorkspace: "fctry-b1",
      herdrPane: "t7",
      state: "unknown",
    });
  });

  it("runs any program of the harness with its arguments before the prompt", async () => {
    const task = await buildTask();
    await f.call("project.update", { id: "demo", harness: "my-agent --fast 'two words'" });
    respond({ "hc get": NOT_FOUND, "hc run": { json: { address: "t7", state: "live" } } });
    await f.call("herdr.launch", { id: task.id });
    expect(calls()[1]?.slice(-5)).toEqual([
      "--",
      "my-agent",
      "--fast",
      "two words",
      "/fctry:start B-1",
    ]);
    expect(f.engine.store.tasks.get(task.id)?.agent?.harness).toBe("my-agent");
  });

  it("sends only the prompt to a live agent, and starts a new one when its terminal finished", async () => {
    const task = await buildTask();
    respond({ "hc get": terminal("live", "idle"), "hc send": { json: { started: null } } });
    const reused = await f.call("herdr.launch", { id: task.id, launcher: "continue" });
    expect(calls()).toEqual([
      ["hc", "get", "--json", "fctry-b1-w"],
      ["hc", "send", "--json", "--", "fctry-b1-w", "/fctry:continue B-1"],
    ]);
    expect(reused).toMatchObject({ workspace: "fctry-b1", pane: "t7", reused: true });

    respond({ "hc get": terminal("finished", null), "hc run": { json: { address: "t8" } } });
    const started = await f.call("herdr.launch", { id: task.id });
    expect(started).toMatchObject({ pane: "t8", reused: false });
  });

  it("reports an hc failure other than an unknown terminal as herdr_unavailable", async () => {
    const task = await buildTask();
    respond({ "hc get": { error: { kind: "core_unreachable", message: "no core is running" } } });
    const error = await f.call("herdr.launch", { id: task.id }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "herdr_unavailable", message: "no core is running" });
    expect(calls().some((args) => args[1] === "run")).toBe(false);
  });
});

describe("poll with herdr-app", () => {
  it("maps what the program reports and clears the herdr fields once its terminal finished", async () => {
    const task = await buildTask();
    f.engine.store.tasks.update(task.id, {
      agent: {
        label: "agent",
        harness: "claude",
        herdrName: "fctry-b1-w",
        herdrWorkspace: "fctry-b1",
        herdrPane: "t7",
        state: "unknown",
      },
    });
    const state = () => f.engine.store.tasks.get(task.id)?.agent?.state;

    respond({ "hc get": terminal("live", "working") });
    await pollAgents(f.engine, appClient);
    expect(state()).toBe("working");

    // `error` waits for a person, as `blocked` does; a program that reports nothing is unknown.
    respond({ "hc get": terminal("live", "error") });
    await pollAgents(f.engine, appClient);
    expect(state()).toBe("blocked");
    respond({ "hc get": terminal("live", null) });
    await pollAgents(f.engine, appClient);
    expect(state()).toBe("unknown");

    respond({ "hc get": terminal("finished", "done") });
    await pollAgents(f.engine, appClient);
    expect(f.engine.store.tasks.get(task.id)?.agent).toEqual({ label: "agent", harness: "claude" });
  });
});

describe("herdr.focus, herdr.status and settings.set with herdr-app", () => {
  it("shows the agent's terminal in the window, and passes on that no window is open", async () => {
    const task = await buildTask();
    f.engine.store.tasks.update(task.id, {
      agent: {
        label: "x",
        harness: "claude",
        herdrName: "fctry-b1-w",
        herdrWorkspace: "fctry-b1",
        herdrPane: "t7",
      },
    });
    respond({ "herdr-app do": { json: {} } });
    expect(await f.call("herdr.focus", { id: task.id })).toEqual({ workspace: "fctry-b1" });
    expect(calls()).toEqual([["herdr-app", "do", "agent.focus", "--terminal", "t7"]]);

    respond({ "herdr-app do": { error: "herdr-app: no Herdr window at /tmp/herdr-app.sock" } });
    const error = await f.call("herdr.focus", { id: task.id }).catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: "herdr_unavailable",
      message: "herdr-app: no Herdr window at /tmp/herdr-app.sock",
    });
  });

  it("reports the app and its runtime as the client's version", async () => {
    respond({
      "herdr-app --version": { text: "herdr-app 0.1.20\n" },
      "hc --version": { text: "hc 0.1.23\n" },
    });
    expect(await f.call("herdr.status", {})).toEqual({
      available: true,
      version: "herdr-app 0.1.20 with hc 0.1.23",
      enabled: true,
      client: "herdr-app",
    });
  });

  it("keeps the client when only the toggle changes, and the toggle when only the client changes", async () => {
    const off = await f.call<Config>("settings.set", { herdr: { enabled: false } });
    expect(off.herdr).toEqual({ enabled: false, client: "herdr-app" });
    const tui = await f.call<Config>("settings.set", { herdr: { client: "herdr" } });
    expect(tui.herdr).toEqual({ enabled: false, client: "herdr" });
  });
});

describe("runHerdrAction with herdr-app", () => {
  const command = "gh pr merge 7 --squash";
  const run = { cwd: "", taskId: "M-3", command };

  it("runs the command in the task's space, reads its exit code and removes the terminal", async () => {
    respond({
      "hc run": { json: { address: "t9" } },
      "hc wait": { json: { ended: true, exit_code: 0, signal: null } },
      "hc read": { text: "merged\n\n" },
      "hc rm": { json: { removed: "t9" } },
    });
    const result = await runHerdrAction(f.engine, { ...run, cwd: f.repo });
    expect(calls()).toEqual([
      [
        "hc",
        "run",
        "--json",
        "--bg",
        "--no-parent",
        "--cwd",
        f.repo,
        "--label",
        "herdr.space=fctry-m3",
        "--",
        command,
      ],
      ["hc", "wait", "--json", "--timeout", "120", "t9"],
      ["hc", "read", "t9"],
      ["hc", "rm", "--json", "t9"],
    ]);
    expect(result).toEqual({
      exitCode: 0,
      lines: ["merged"],
      workspace: "fctry-m3",
      workspaceOpen: false,
    });
  });

  it("reports a failed command's exit code, and leaves a command that is still running open", async () => {
    respond({
      "hc run": { json: { address: "t9" } },
      "hc wait": { json: { ended: true, exit_code: 3, signal: null } },
      "hc read": { text: "failed\n" },
      "hc rm": { json: { removed: "t9" } },
    });
    expect(await runHerdrAction(f.engine, { ...run, cwd: f.repo })).toMatchObject({
      exitCode: 3,
      lines: ["failed"],
      workspaceOpen: false,
    });

    writeFileSync(join(fakeDir, "calls.jsonl"), "");
    respond({
      "hc run": { json: { address: "t9" } },
      "hc wait": { json: { ended: false, exit_code: null, signal: null, reason: "timeout" } },
      "hc read": { text: "waiting for review\n" },
    });
    expect(await runHerdrAction(f.engine, { ...run, cwd: f.repo })).toMatchObject({
      exitCode: null,
      workspaceOpen: true,
    });
    expect(calls().some((args) => args[1] === "rm")).toBe(false);
  });
});
