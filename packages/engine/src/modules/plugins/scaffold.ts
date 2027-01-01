import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { FctryError, PLUGIN_MANIFEST_FILE, qualifiedId } from "@fctry/core";
import type { PluginManifest, Process, ScaffoldPart } from "@fctry/core";
import type { Engine } from "../../types.ts";
import { isFile } from "./files.ts";

/** What a scaffolded plugin calls the SDK types it is checked against. */
export const SDK_TYPES_FILE = "fctry-plugin-sdk.d.ts";

/**
 * The SDK declaration file of this fctry: `sdk/plugin-sdk.d.ts` of the published package, or
 * `packages/plugin-sdk/plugin-sdk.d.ts` of the repository (both two levels above `plugins/core`).
 */
export async function sdkTypesPath(engine: Engine): Promise<string> {
  const root = dirname(dirname(engine.corePluginDir));
  for (const file of [
    join(root, "sdk", "plugin-sdk.d.ts"),
    join(root, "packages", "plugin-sdk", "plugin-sdk.d.ts"),
  ]) {
    if (await isFile(file)) return file;
  }
  throw new FctryError("not_found", `The plugin SDK types are missing below ${root}`);
}

/** Checks `*.mjs` of the plugin against the SDK types: `npx tsc -p jsconfig.json`. */
const JSCONFIG = {
  compilerOptions: {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    strict: true,
    target: "es2024",
    module: "nodenext",
    moduleResolution: "nodenext",
    lib: ["es2024", "dom", "dom.iterable"],
    types: [],
    skipLibCheck: true,
  },
  include: ["*.mjs", SDK_TYPES_FILE],
};

/** `my-plugin` as `My plugin`. */
function title(id: string): string {
  const words = id.replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A 1 to 3 letter id prefix for the plugin's process that no registered process uses. */
function freePrefix(engine: Engine, id: string): string {
  const used = new Set(engine.processes.list().map((info) => info.process.idPrefix));
  const letters = id.replace(/[^a-z]/g, "").toUpperCase();
  const initials = id
    .split("-")
    .map((part) => part.replace(/[^a-z]/g, "").charAt(0))
    .join("")
    .toUpperCase();
  const candidates = [
    initials.slice(0, 3),
    letters.slice(0, 1),
    letters.slice(0, 2),
    letters.slice(0, 3),
  ];
  for (const candidate of candidates) {
    if (candidate !== "" && !used.has(candidate)) return candidate;
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  for (const first of alphabet) {
    for (const second of alphabet) {
      if (!used.has(`${first}${second}`)) return `${first}${second}`;
    }
  }
  throw new Error("No free id prefix is left");
}

function skillFile(id: string): string {
  return [
    "---",
    `name: ${id}`,
    `description: Work a task of the ${id} plugin in fctry. Use when a fctry task is in a stage whose skill is ${id}/${id}.`,
    "---",
    "",
    `# ${title(id)}`,
    "",
    "1. Read the user's request alongside the brief from `task_start` or `task_continue`: the ticket, `brief.next` and any feedback.",
    "2. Carry out and verify the request within the stage rules, in `brief.task.worktree.path` when the task has one. Follow `brief.next` where it still applies.",
    "3. When the stage is done, call `task_advance` and follow the new `brief.next`.",
    "",
    "Stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.",
    "",
  ].join("\n");
}

function processFile(engine: Engine, id: string, parts: ReadonlySet<ScaffoldPart>): Process {
  return {
    schema: 1,
    id,
    // Kind build, so its tasks show in the Build area's process control.
    kind: "build",
    title: title(id),
    idPrefix: freePrefix(engine, id),
    worktree: "branch",
    limits: { maxFixRounds: 2, maxRedRounds: 3 },
    detailTabs: ["ticket", "changes", "activity"],
    stages: [
      { id: "inbox", title: "Inbox", card: "ticket", skill: null, driver: "human" },
      {
        id: "working",
        title: "Working",
        card: parts.has("ui") ? "card" : "working",
        skill: `${id}/${id}`,
        driver: "agent",
      },
      { id: "done", title: "Done", card: "done", skill: null, terminal: true },
    ],
    transitions: [
      { from: "inbox", to: "working", guards: [] },
      {
        from: "working",
        to: "done",
        guards: parts.has("server") ? [qualifiedId(id, "ready")] : [],
      },
    ],
  };
}

/** The basic integration uses fctry's managed Pi transport, with one optional role field. */
const AGENT_PRESET = `  fctry.agents.register({
    configure({ options }) {
      return {
        kind: "pi",
        command: ["pi", "--mode", "rpc", ...(options.model ? ["--model", options.model] : [])],
      };
    },
  });`;

function agentFile(): string {
  return `// @ts-check
/** @import { PluginServerApi } from "@fctry/plugin-sdk" */

/** @param {PluginServerApi} fctry */
export default function register(fctry) {
${AGENT_PRESET}
}
`;
}

function serverFile(id: string, agent: boolean): string {
  return `// @ts-check
/** @import { PluginServerApi } from "@fctry/plugin-sdk" */

/**
 * Runs inside the fctry daemon. The guard ${id}:ready passes once ${id}.mark-ready was called for
 * the task, or always while the setting requireReady is off.
 * @param {PluginServerApi} fctry
 */
export default function register(fctry) {
${agent ? AGENT_PRESET + "\n" : ""}  const { z } = fctry;
  fctry.guards.register("ready", (ctx) =>
    fctry.settings.get().requireReady === false || fctry.kv.get(\`ready:\${ctx.task.id}\`) === true
      ? { ok: true }
      : { ok: false, reason: \`Task \${ctx.task.id} is not marked ready. Run ${id}.mark-ready.\` },
  );
  fctry.commands.register({
    name: "${id}.mark-ready",
    description: "Mark a task ready to leave its working stage.",
    input: z.strictObject({ id: z.string().describe("The task id, like B-14") }),
    mcp: true,
    handler(input) {
      fctry.kv.set(\`ready:\${input.id}\`, true);
      return { id: input.id, ready: true };
    },
  });
}
`;
}

function uiFile(id: string): string {
  return `// @ts-check
/** @import { PluginUiHost, TaskDetail } from "@fctry/plugin-sdk" */

// A browser ES module: fctry sets \`task\` and \`fctry\` on the element, again on every change.
const tag = "fctry-${id}-card";

class Card extends HTMLElement {
  /** @type {TaskDetail | null} */
  #task = null;
  #line = document.createElement("p");

  constructor() {
    super();
    this.attachShadow({ mode: "open" }).append(this.#line);
  }

  /** @param {TaskDetail} value */
  set task(value) {
    this.#task = value;
    this.render();
  }

  /** @param {PluginUiHost} value */
  set fctry(value) {
    if (this.shadowRoot !== null) this.shadowRoot.adoptedStyleSheets = [value.styles];
    this.render();
  }

  render() {
    const task = this.#task;
    if (task === null) return;
    // The host card frame already shows the id and title; this line adds the plugin's view.
    const stage = task.process.stages.find((candidate) => candidate.id === task.stage);
    this.#line.className = "meta";
    this.#line.textContent = \`${id}: \${stage?.title ?? task.stage}\`;
  }
}

if (customElements.get(tag) === undefined) customElements.define(tag, Card);
`;
}

/**
 * Writes a working plugin skeleton into `dir`: the manifest and one skill, plus a process, a
 * `server.mjs` registering one guard, one command and one setting, or a `ui.mjs` defining one
 * card element per `with` entry. Code comes with the SDK types and a `jsconfig.json` that checks
 * it. Returns the written files, relative to `dir`.
 */
export async function writeScaffold(
  engine: Engine,
  dir: string,
  id: string,
  withParts: readonly ScaffoldPart[],
): Promise<string[]> {
  const parts = new Set(withParts);
  const manifest: PluginManifest = {
    schema: 1,
    id,
    name: title(id),
    version: "0.1.0",
    description: `The ${id} plugin`,
  };
  const files: Record<string, string> = {
    [`skills/${id}/SKILL.md`]: skillFile(id),
  };
  if (parts.has("process")) {
    manifest.processes = [`processes/${id}.json`];
    files[`processes/${id}.json`] = `${JSON.stringify(processFile(engine, id, parts), null, 2)}\n`;
  }
  if (parts.has("server")) {
    manifest.server = "server.mjs";
    manifest.settings = [
      {
        key: "requireReady",
        type: "boolean",
        label: "Require mark-ready",
        help: `On: a task leaves its working stage only after ${id}.mark-ready. Off: it leaves freely.`,
        default: true,
      },
    ];
    files["server.mjs"] = serverFile(id, parts.has("agent"));
  }
  if (parts.has("agent")) {
    manifest.agentRuntime = {
      fields: [{ key: "model", label: "Model", help: "Leave empty to use Pi’s default model." }],
    };
    manifest.server = "server.mjs";
    files["server.mjs"] ??= agentFile();
  }
  if (parts.has("ui")) {
    manifest.ui = "ui.mjs";
    manifest.cards = { card: `fctry-${id}-card` };
    files["ui.mjs"] = uiFile(id);
  }
  if (manifest.server || manifest.ui) {
    files[SDK_TYPES_FILE] = await readFile(await sdkTypesPath(engine), "utf8");
    files["jsconfig.json"] = `${JSON.stringify(JSCONFIG, null, 2)}\n`;
  }
  files[PLUGIN_MANIFEST_FILE] = `${JSON.stringify(manifest, null, 2)}\n`;
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, { flag: "wx" });
  }
  return Object.keys(files).sort();
}
