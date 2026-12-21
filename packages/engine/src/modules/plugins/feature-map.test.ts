import { execFileSync, execSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Brief, GateView, PluginSummary, PluginValidation, Task } from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gateModule } from "../gate/index.ts";
import { tasksModule } from "../tasks/index.ts";
import { CORE_PLUGIN_DIR, SPEC, fixture, gitIn } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { pluginsModule } from "./index.ts";

const PLUGIN = join(dirname(CORE_PLUGIN_DIR), "feature-map");
const VERIFY = join(PLUGIN, "verify.mjs");
const KEY = "verify-store/search";
const SKILL = ".agents/skills/verify-store";
const MAP = `${SKILL}/features/search.md`;
const DRIVER = `${SKILL}/drivers/search.mjs`;
const RECORD = `${SKILL}/features/search.fctry.json`;
const SOURCE = "src/search/index.mjs";
const IMPLEMENTATION = `export const search = (query) => ["Tea", "Milk"].filter((item) => item.includes(query));\n`;
const DESCRIPTION = `---
covers:
  - src/search/**
last_verified: null
status: draft
---

# Product search

## Sub-features
- Find a drink.

## How to get to it (user POV)
Enter the name in the catalog search box.

## Driving it with Node
Search for Tea and check the matching products.

## Gotchas
Names are case sensitive.
`;
const DRIVE = `import assert from "node:assert/strict";
import { search } from "../../../../src/search/index.mjs";
export default function drive() { assert.deepEqual(search("Tea"), ["Tea"]); }
`;

interface Feature {
  key: string;
  affected: boolean;
  status: string;
  changed: string[];
  problems: string[];
}
interface List {
  features: Feature[];
  coverage: { covered: number; total: number };
  uncovered: string[];
  problems: string[];
}
interface Detail extends Feature {
  command: string;
  files: string[];
  markdown: string;
}

let f: Fixture;
beforeEach(async () => {
  f = await fixture([tasksModule, pluginsModule, gateModule]);
  await f.call("project.add", { path: f.repo });
});
afterEach(async () => f.cleanup());

function write(root: string, file: string, text: string) {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
function pair(root: string) {
  write(root, SOURCE, IMPLEMENTATION);
  write(root, MAP, DESCRIPTION);
  write(root, DRIVER, DRIVE);
}
function commit(root: string) {
  gitIn(root, "add", ".");
  gitIn(root, "commit", "-qm", "Feature changes");
}
async function enable() {
  const plugin = await f.call<PluginSummary>("plugin.approve", { id: "feature-map" }, "ui");
  expect(plugin).toMatchObject({ state: "enabled" });
}
function record() {
  return spawnSync(process.execPath, [VERIFY, KEY, "--record"], { cwd: f.repo, encoding: "utf8" });
}
const list = (input: Record<string, unknown> = { project: "demo" }) =>
  f.call<List>("feature-map.list", input, "agent");
const get = (input: Record<string, unknown> = { project: "demo" }) =>
  f.call<Detail>("feature-map.get", { ...input, key: KEY }, "agent");
async function start(process = "core/build") {
  const { id } = await f.call<Task>("task.create", {
    project: "demo",
    process,
    title: "Search",
    ...(process === "core/build" ? { spec: SPEC } : {}),
  });
  return f.call<Brief>("task.start", { id }, "agent");
}
async function gate(id: string) {
  await f.call("gate.run", { id }, "agent");
  const view = await f.call<GateView>("gate.get", { id, wait: true }, "agent");
  return view.run?.checks.find((check) => check.id === "feature-map:check");
}

describe("feature maps in the task workflow", () => {
  it("needs approval, leaves projects without maps alone and respects each project's policy", async () => {
    const listed = await f.call<PluginSummary[]>("plugin.list", {});
    expect(listed.find((plugin) => plugin.id === "feature-map")).toMatchObject({
      state: "needs_approval",
      enabled: false,
    });
    expect(await f.call<PluginValidation>("plugin.validate", { path: PLUGIN })).toEqual({
      ok: true,
      problems: [],
    });
    await enable();
    const brief = await start();
    expect(brief.notes).toEqual([]);
    const id = brief.task.id;
    expect(await gate(id)).toMatchObject({ status: "skip" });
    await f.call(
      "plugin.configure",
      { id: "feature-map", project: "demo", values: { mode: "required" } },
      "ui",
    );
    expect(await gate(id)).toMatchObject({
      status: "fail",
      lines: [expect.stringContaining("No maps")],
    });
    const cwd = brief.task.worktree?.path ?? "";
    pair(cwd);
    execFileSync(process.execPath, [VERIFY, KEY, "--record"], { cwd });
    write(cwd, "notes.txt", "No map covers this path");
    expect(await gate(id)).toMatchObject({
      status: "fail",
      lines: ["No feature covers notes.txt"],
    });
    await f.call(
      "plugin.configure",
      { id: "feature-map", project: "demo", values: { mode: "off" } },
      "ui",
    );
    expect(await gate(id)).toMatchObject({ status: "skip" });
    expect((await list({ task: id })).features[0]?.status).toBe("verified");
    expect((await f.call<Brief>("task.continue", { id }, "agent")).notes).toEqual([]);
  });

  it("maps planned paths during Refine, including new files, and counts shared files once across apps", async () => {
    await enable();
    pair(f.repo);
    write(f.repo, MAP.replace("verify-store", "verify-mobile"), DESCRIPTION);
    write(f.repo, DRIVER.replace("verify-store", "verify-mobile"), DRIVE);
    write(f.repo, ".gitignore", "src/search/ignored/\n");
    write(f.repo, "src/search/ignored/debug.txt", "ignored");
    const brief = await start("core/refine");
    expect(brief.notes[0]?.text).toContain("planned repository paths");
    const input = { task: brief.task.id, paths: ["src/search/new/query.ts", "src/cart.ts"] };
    const result = await list(input);
    expect(result.coverage).toEqual({ covered: 1, total: 3 });
    expect(result.uncovered).toEqual(["src/cart.ts"]);
    expect(result.features.map((feature) => feature.key).sort()).toEqual([
      "verify-mobile/search",
      KEY,
    ]);
    for (const feature of result.features)
      expect(feature).toMatchObject({
        status: "draft",
        affected: true,
        changed: ["src/search/new/query.ts"],
      });
    const detail = await get(input);
    expect(detail.files).toEqual([SOURCE]);
    expect(detail.markdown).toContain("Enter the name");
    await expect(list({ task: brief.task.id, project: "demo" })).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(
      f.call("feature-map.get", { project: "demo", key: "../../README" }, "agent"),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("blocks drift in a worktree, accepts a fresh run and hands independent checks to Review", async () => {
    await enable();
    pair(f.repo);
    write(f.repo, "ok.txt", "proof");
    execFileSync(process.execPath, [VERIFY, KEY, "--record"], { cwd: f.repo });
    commit(f.repo);
    const brief = await start();
    const id = brief.task.id;
    const cwd = brief.task.worktree?.path ?? "";
    expect(brief.notes[0]?.text).toContain("feature-map_get");
    const update = `${IMPLEMENTATION}\nexport const suggestions = true;\n`;
    write(cwd, SOURCE, update);
    commit(cwd);
    const stale = await get({ task: id });
    expect(stale).toMatchObject({ status: "stale", affected: true, changed: [SOURCE] });
    expect(await get()).toMatchObject({ status: "verified", affected: false });
    await f.call("task.advance", { id }, "agent");
    const red = await f.call<GateView>("gate.get", { id, wait: true }, "agent");
    expect(red.run?.green).toBe(false);
    expect(red.run?.report).toContain("differ from the verification record");
    expect((await f.call<Brief>("task.continue", { id }, "agent")).notes[0]?.text).toContain(
      "affected maps",
    );
    execSync(stale.command, { cwd });
    expect(await get({ task: id })).toMatchObject({ status: "verified", files: [SOURCE] });
    await f.call("task.advance", { id }, "agent");
    const green = await f.call<GateView>("gate.get", { id, wait: true }, "agent");
    expect(green.run?.green).toBe(true);
    const review = await f.call<Brief>("task.start", { id, role: "reviewer" }, "agent");
    expect(review.notes[0]?.text).toContain("never edit or record as reviewer");
  });

  it("never runs project code in the daemon, rejects unmatched pairs, and only gates affected drafts", async () => {
    await enable();
    pair(f.repo);
    write(
      f.repo,
      DRIVER,
      `import {writeFileSync} from "node:fs"; writeFileSync("driver-ran","unexpected");`,
    );
    commit(f.repo);
    const brief = await start("core/fix");
    const id = brief.task.id;
    const cwd = brief.task.worktree?.path ?? "";
    expect(brief.notes[0]?.text).toContain("affected maps");
    write(cwd, "docs/guide.txt", "changed");
    expect(await gate(id)).toMatchObject({ status: "pass" });
    write(cwd, "src/search/new file.mjs", "export const value = true;");
    expect(await gate(id)).toMatchObject({
      status: "fail",
      lines: [expect.stringContaining("draft")],
    });
    write(
      cwd,
      MAP,
      DESCRIPTION.replace("status: draft", "status: verified").replace("null", "2025-01-01"),
    );
    expect(await get({ task: id })).toMatchObject({ status: "stale" });
    expect(await gate(id)).toMatchObject({
      status: "fail",
      lines: [expect.stringContaining("Missing verification record")],
    });
    write(cwd, MAP, DESCRIPTION.replace("## Gotchas", "## Missing"));
    expect(await gate(id)).toMatchObject({
      status: "fail",
      lines: [expect.stringContaining("missing section ## Gotchas")],
    });
    rmSync(join(cwd, DRIVER));
    expect((await get({ task: id })).problems).toContain(`Missing driver ${DRIVER}`);
    rmSync(join(cwd, MAP));
    expect(await gate(id)).toMatchObject({
      status: "fail",
      lines: [expect.stringContaining("No maps")],
    });
    write(cwd, DRIVER, DRIVE);
    expect((await list({ task: id })).problems).toEqual([`${DRIVER}: missing ${MAP}`]);
    expect(existsSync(join(cwd, "driver-ran"))).toBe(false);
  });
});

describe("project feature map history", () => {
  const checkpoint = ".fctry/feature-map.json";
  const plan = (
    action: "create" | "update",
    scope: { project: string } | { task: string } = { project: "demo" },
  ) =>
    f.call<{ finishCommand: string; diffCommand: string; changed: string[] }>(
      "feature-map.plan",
      { ...scope, action },
      "agent",
    );
  const open = (action: "create" | "update") =>
    f.call<{ id: string }>("feature-map.start", { project: "demo", action }, "ui");

  it("creates a scoped Build task and records the source commit only in its worktree", async () => {
    await enable();
    write(f.repo, SOURCE, IMPLEMENTATION);
    commit(f.repo);
    const head = gitIn(f.repo, "rev-parse", "HEAD");
    await expect(plan("update")).rejects.toMatchObject({ code: "conflict" });
    const { id } = await open("create");
    expect(await open("create")).toMatchObject({ id, existed: true });
    const brief = await f.call<Brief>("task.start", { id }, "agent");
    expect(brief.notes[0]?.text).toContain("feature-map_plan");
    const cwd = brief.task.worktree?.path ?? "";
    const initial = await plan("create", { task: id });
    expect(initial).toMatchObject({ base: null, head, current: false, diffCommand: null });
    expect(() => execSync(initial.finishCommand, { cwd, stdio: "pipe" })).toThrow(
      /at least one map/,
    );
    pair(cwd);
    execSync((await get({ task: id })).command, { cwd });
    execSync(initial.finishCommand, { cwd });
    expect(existsSync(join(f.repo, checkpoint))).toBe(false);
    expect(await list({ task: id })).toMatchObject({
      checkpoint: { createdCommit: head, lastCommit: head },
      coverage: { total: 2, covered: 1 },
      uncovered: [],
    });
    expect(await f.call("proof.run", { id, criterion: "P1" }, "agent")).toMatchObject({
      passed: true,
    });
    expect(await gate(id)).toMatchObject({ status: "pass" });
  });

  it("advances only over the new source diff and keeps both sides of renames", async () => {
    await enable();
    const cwd = f.repo;
    pair(cwd);
    commit(cwd);
    const first = gitIn(cwd, "rev-parse", "HEAD");
    const initial = await plan("create");
    execSync(initial.finishCommand, { cwd });
    await expect(plan("create")).rejects.toMatchObject({ code: "conflict" });
    expect(await plan("update")).toMatchObject({ current: true, finishCommand: null });
    execSync((await get()).command, { cwd });
    commit(cwd);
    expect(await open("update")).toEqual({ current: true });
    expect(await plan("update")).toMatchObject({ current: true, changed: [], diffCommand: null });
    write(cwd, SOURCE, `${IMPLEMENTATION}export const suggestions = true;\n`);
    write(cwd, "src/new page.ts", "new page\n");
    commit(cwd);
    const second = gitIn(cwd, "rev-parse", "HEAD");
    const update = await plan("update");
    expect(update).toMatchObject({
      base: first,
      head: second,
      current: false,
      affected: [{ key: KEY, changed: [SOURCE] }],
      uncovered: ["src/new page.ts"],
    });
    const patch = execSync(update.diffCommand, { cwd, encoding: "utf8" });
    expect(patch).toContain("+export const suggestions");
    expect(patch).toContain("+new page");
    expect(patch).not.toContain(checkpoint);
    expect(patch).not.toContain(MAP);
    expect(patch).not.toContain("README.md");
    const { id } = await open("update");
    const brief = await f.call<Brief>("task.start", { id }, "agent");
    expect(brief.task.spec).toContain(first);
    expect(await plan("update", { task: id })).toMatchObject({ base: first, head: second });
    execSync((await get()).command, { cwd });
    execSync(update.finishCommand, { cwd });
    expect(await list()).toMatchObject({
      checkpoint: { createdCommit: first, lastCommit: second },
    });
    gitIn(cwd, "mv", SOURCE, "src/renamed.mjs");
    commit(cwd);
    const rename = await plan("update");
    expect(rename).toMatchObject({
      base: second,
      affected: [{ key: KEY, changed: [SOURCE] }],
      uncovered: ["src/renamed.mjs"],
    });
    expect(rename.changed).not.toContain("src/new page.ts");
    expect(execSync(rename.diffCommand, { cwd, encoding: "utf8" })).not.toContain("new page");
    write(cwd, "later.txt", "later");
    commit(cwd);
    expect(() => execSync(rename.finishCommand, { cwd, stdio: "pipe" })).toThrow(/changed/);
    expect(await list()).toMatchObject({
      checkpoint: { createdCommit: first, lastCommit: second },
    });
  });

  it("never substitutes a full scan for an invalid, missing or divergent base", async () => {
    await enable();
    const cwd = f.repo;
    const createdCommit = gitIn(cwd, "rev-parse", "HEAD");
    gitIn(cwd, "switch", "-qc", "other");
    write(cwd, "other.txt", "other");
    commit(cwd);
    const other = gitIn(cwd, "rev-parse", "HEAD");
    gitIn(cwd, "switch", "-q", "main");
    for (const lastCommit of ["--help", "f".repeat(40), other]) {
      const state = JSON.stringify({ schema: 1, createdCommit, lastCommit });
      write(cwd, checkpoint, state);
      await expect(plan("update")).rejects.toMatchObject({ code: "conflict" });
      expect(readFileSync(join(cwd, checkpoint), "utf8")).toBe(state);
    }
  });
});

describe("local verification records", () => {
  it("tracks the exact map, driver and covered file set through additions, deletions and failed reruns", async () => {
    await enable();
    pair(f.repo);
    write(
      f.repo,
      DRIVER,
      `import {existsSync} from 'node:fs';\n${DRIVE.replace("assert.deepEqual", 'assert.ok(!existsSync("fail")); assert.deepEqual')}`,
    );
    write(f.repo, "src/search/other.mjs", "export const other = true;");
    commit(f.repo);
    const cwd = f.repo;
    const initial = await get();
    execFileSync(process.execPath, [VERIFY, KEY], { cwd });
    expect(readFileSync(join(cwd, MAP), "utf8")).toBe(DESCRIPTION);
    expect(existsSync(join(cwd, RECORD))).toBe(false);
    execSync(initial.command, { cwd });
    expect((await get()).status).toBe("verified");
    for (const path of [DRIVER, MAP, SOURCE]) {
      const contents = readFileSync(join(cwd, path), "utf8");
      write(cwd, path, `${contents}\n`);
      expect((await get()).status).toBe("stale");
      write(cwd, path, contents);
    }
    write(cwd, "src/search/extra.mjs", "export const other = true;");
    expect((await get()).status).toBe("stale");
    rmSync(join(cwd, "src/search/extra.mjs"));
    rmSync(join(cwd, "src/search/other.mjs"));
    expect(await get()).toMatchObject({ status: "stale", files: [SOURCE] });
    gitIn(cwd, "restore", "src/search/other.mjs");
    write(cwd, "fail", "driver refuses");
    expect((await get()).status).toBe("verified");
    const failed = record();
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("AssertionError");
    expect(existsSync(join(cwd, RECORD))).toBe(false);
    expect((await get()).status).toBe("stale");
  });

  it("refuses an early exit, mid-run source changes and a symlink outside the checkout", async () => {
    await enable();
    const cwd = f.repo;
    pair(cwd);
    write(cwd, DRIVER, `export default () => process.exit(0)`);
    expect(record().status).toBe(1);
    write(
      cwd,
      DRIVER,
      `import {writeFileSync} from 'node:fs'; export default () => writeFileSync('${SOURCE}', 'changed')`,
    );
    expect(record().stderr).toContain("changed during the drive");
    expect(existsSync(join(cwd, RECORD))).toBe(false);
    const outside = join(f.root, "outside.md");
    writeFileSync(outside, DESCRIPTION);
    rmSync(join(cwd, MAP));
    symlinkSync(outside, join(cwd, MAP));
    expect(await get()).toMatchObject({ status: "invalid", markdown: "" });
    expect(record().status).toBe(1);
    expect(readFileSync(outside, "utf8")).toBe(DESCRIPTION);
  });

  it("delegates to an existing Aletha-style drive script, requires its verdict and binds the harness", async () => {
    await enable();
    const cwd = f.repo;
    pair(cwd);
    const harness = `${SKILL}/scripts/drive.mjs`;
    // A harness can itself implement a mapped feature (e.g. Aletha's drive-cleanup).
    write(cwd, MAP, DESCRIPTION.replace("src/search/**", harness));
    write(cwd, harness, `import drive from '../drivers/search.mjs'; await drive();`);
    expect((await get()).files).toEqual([harness]);
    expect(record().stderr).toContain("exited without a verdict");
    write(
      cwd,
      harness,
      `import drive from '../drivers/search.mjs'; await drive(); console.log('drive '+process.argv[2]+': ok');`,
    );
    expect(record().status).toBe(0);
    expect((await get()).status).toBe("verified");
    write(cwd, harness, "throw new Error('Outdated harness');");
    expect(await get({ project: "demo", paths: [harness] })).toMatchObject({
      status: "stale",
      affected: true,
    });
  });
});
