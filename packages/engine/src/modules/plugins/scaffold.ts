import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PLUGIN_MANIFEST_FILE, qualifiedId } from "@fctry/core";
import type { PluginManifest, Process, ScaffoldPart } from "@fctry/core";
import type { Engine } from "../../types.ts";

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
    "1. Read the brief `task_start` or `task_continue` returned: the ticket, `brief.next` and any feedback.",
    "2. Do the work of this stage in `brief.task.worktree.path` when the task has one.",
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

function serverFile(id: string): string {
  return `/**
 * Runs inside the fctry daemon. \`fctry\` is the PluginServerApi of @fctry/core.
 * The guard ${id}:ready passes once ${id}.mark-ready was called for the task.
 */
export default function register(fctry) {
  fctry.guards.register("ready", (ctx) =>
    fctry.kv.get(\`ready:\${ctx.task.id}\`) === true
      ? { ok: true }
      : { ok: false, reason: \`Task \${ctx.task.id} is not marked ready. Run ${id}.mark-ready.\` },
  );
  fctry.commands.register({
    name: "${id}.mark-ready",
    description: "Mark a task ready to leave its working stage.",
    input: fctry.z.strictObject({ id: fctry.z.string() }),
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
  return `// A browser ES module: fctry sets \`task\` and \`fctry\` on the element, again on every change.
const tag = "fctry-${id}-card";

class Card extends HTMLElement {
  #task = null;
  #fctry = null;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  set task(value) {
    this.#task = value;
    this.render();
  }

  get task() {
    return this.#task;
  }

  set fctry(value) {
    this.#fctry = value;
    if (value?.styles) this.shadowRoot.adoptedStyleSheets = [value.styles];
    this.render();
  }

  get fctry() {
    return this.#fctry;
  }

  render() {
    const root = this.shadowRoot;
    root.replaceChildren();
    if (this.#task === null) return;
    // The host card frame already shows the id and title; this line adds the plugin's view.
    const stages = this.#task.process?.stages ?? [];
    const stage = stages.find((candidate) => candidate.id === this.#task.stage);
    const line = document.createElement("p");
    line.textContent = \`${id}: \${stage?.title ?? this.#task.stage}\`;
    root.append(line);
  }
}

if (customElements.get(tag) === undefined) customElements.define(tag, Card);
`;
}

/**
 * Writes a working plugin skeleton into `dir`: the manifest and one skill, plus a process, a
 * `server.mjs` registering one guard, or a `ui.mjs` defining one card element per `with` entry.
 * Returns the written files, relative to `dir`.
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
    files["server.mjs"] = serverFile(id);
  }
  if (parts.has("ui")) {
    manifest.ui = "ui.mjs";
    manifest.cards = { card: `fctry-${id}-card` };
    files["ui.mjs"] = uiFile(id);
  }
  files[PLUGIN_MANIFEST_FILE] = `${JSON.stringify(manifest, null, 2)}\n`;
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, { flag: "wx" });
  }
  return Object.keys(files).sort();
}
