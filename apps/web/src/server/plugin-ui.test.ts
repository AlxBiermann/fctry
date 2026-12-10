import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pluginApprovedShaKey } from "@fctry/core";
import { createEngine } from "@fctry/engine";
import type { Engine } from "@fctry/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handlePluginUi } from "./plugin-ui.ts";

const CORE_PLUGIN_DIR = resolve(import.meta.dirname, "../../../../plugins/core");
const FILES: Record<string, string> = {
  "ui.mjs": 'import "./lib/view.mjs";\n',
  "lib/view.mjs": "export {};\n",
  "server.mjs": "export default function () {}\n",
};

let root: string;
let engine: Engine;

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const get = (path: string) =>
  handlePluginUi(engine, new Request(`http://127.0.0.1:4780/api/plugins/demo/${path}`));

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "fctry-plugin-ui-")));
  const dir = join(root, "demo");
  mkdirSync(join(dir, "lib"), { recursive: true });
  writeFileSync(
    join(dir, "fctry-plugin.json"),
    JSON.stringify({ schema: 1, id: "demo", name: "Demo", version: "0.1.0", ui: "ui.mjs" }),
  );
  for (const [path, text] of Object.entries(FILES)) writeFileSync(join(dir, path), text);
  engine = await createEngine({
    home: join(root, "home"),
    corePluginDir: CORE_PLUGIN_DIR,
    modules: [],
  });
  engine.store.plugins.upsert({
    id: "demo",
    scope: "global",
    projectId: null,
    path: dir,
    version: "0.1.0",
    enabled: true,
    approved: true,
    state: "enabled",
    error: null,
    loadedAt: null,
  });
  engine.store.meta.set(
    pluginApprovedShaKey("demo"),
    JSON.stringify({
      files: Object.fromEntries(Object.entries(FILES).map(([path, text]) => [path, sha(text)])),
    }),
  );
});

afterAll(async () => {
  await engine.close();
  rmSync(root, { recursive: true, force: true });
});

describe("/api/plugins/<id>/<path>.mjs", () => {
  it("serves ui.mjs and the approved modules it imports", async () => {
    for (const path of ["ui.mjs", "lib/view.mjs"]) {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(FILES[path]);
    }
  });

  it("refuses anything outside the plugin's approved modules", async () => {
    for (const path of [
      "lib/missing.mjs",
      "fctry-plugin.json",
      "..%2F..%2Fsecret.mjs",
      ".hidden/x.mjs",
      "node_modules/x/index.js",
    ]) {
      expect((await get(path)).status).toBe(404);
    }
    writeFileSync(join(root, "demo", "lib", "view.mjs"), "export const changed = 1;\n");
    expect((await get("lib/view.mjs")).status).toBe(404);
  });
});
