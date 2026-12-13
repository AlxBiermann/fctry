import { readFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CORE_PLUGIN_ID,
  FctryError,
  definitions,
  invalidInput,
  isCommandName,
  isHuman,
} from "@fctry/core";
import type { Actor, AnyCommandDefinition, FactoryEvent, NewEvent } from "@fctry/core";
import { z } from "zod";
import { loadCoreProcesses, readManifest } from "./process-loader.ts";
import {
  createBriefNoteRegistry,
  createCommandRegistry,
  createGateCheckRegistry,
  createGuardRegistry,
  createProcessRegistry,
} from "./registries.ts";
import { ensurePrivateDir, restrictExistingProofs, restrictPrivateFile } from "./private-files.ts";
import { createSkillsTree } from "./skills-tree.ts";
import type { SkillSource } from "./skills-tree.ts";
import { openStore } from "./store/index.ts";
import type { CreateEngineOptions, Engine, EngineModule, Handler, Store } from "./types.ts";

/**
 * Directories of the home every part of the daemon expects, kept to the owner (0700): they hold
 * proof transcripts and artifacts, logs and run state. A symlink there is the user's choice and
 * is left as it is.
 */
const HOME_DIRS = ["artifacts", "transcripts", "plugins", "harness", "run", "logs"] as const;

/** `meta` key set once the transcripts and artifacts of older releases were restricted. */
const PRIVATE_PROOFS_KEY = "home:private-proofs";

/**
 * The ids of the enabled plugins with an entry skill, a sorted JSON array. The skill tree writes
 * it; the CLI and the `/mcp` route read it.
 */
export function entrySkillsFile(home: string): string {
  return join(home, "run", "entry-skills.json");
}

/** What `entrySkillsFile` holds; nothing when it is missing or cannot be parsed. */
export async function readPluginEntrySkills(home: string): Promise<string[]> {
  try {
    const text = await readFile(entrySkillsFile(home), "utf8");
    return z.array(z.string()).parse(JSON.parse(text));
  } catch {
    return [];
  }
}

/** The materialised skill tree below the home. */
export function skillsRoot(home: string): string {
  return join(home, "run", "skills");
}

function packageVersion(): string {
  const text = readFileSync(new URL("../package.json", import.meta.url), "utf8");
  return z.object({ version: z.string() }).parse(JSON.parse(text)).version;
}

function errorDetail(error: unknown): string | null {
  return error instanceof Error ? (error.stack ?? error.message) : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const dispatchQueues = new WeakMap<Engine, () => Promise<void>>();

/**
 * Resolves once every event emitted so far has been delivered to the modules' `onEvent` (and
 * whatever those emitted in turn). Tests and the seed script use it to wait for side effects.
 */
export async function settled(engine: Engine): Promise<void> {
  await dispatchQueues.get(engine)?.();
}

/**
 * Writes an `errors` row and its `error.reported` event. A failure while reporting is only
 * logged, so reporting can never loop.
 */
export function recordError(
  engine: Engine,
  source: string,
  error: unknown,
  where: { projectId?: string | null; taskId?: string | null } = {},
): void {
  try {
    const row = engine.store.errors.insert({
      projectId: where.projectId ?? null,
      taskId: where.taskId ?? null,
      source,
      message: errorMessage(error),
      detail: errorDetail(error),
    });
    engine.emit({
      projectId: row.projectId,
      taskId: row.taskId,
      type: "error.reported",
      actor: "system",
      data: { errorId: row.id, source, message: row.message },
    });
  } catch (inner) {
    console.error("fctry: could not record an error", error, inner);
  }
}

export async function createEngine(opts: CreateEngineOptions): Promise<Engine> {
  // A new home is private; an existing one may be shared on purpose and keeps its mode.
  await mkdir(opts.home, { recursive: true, mode: 0o700 });
  for (const dir of HOME_DIRS) ensurePrivateDir(join(opts.home, dir));
  // SQLite gives its -wal and -shm files the database's mode, so the database comes first.
  const db = join(opts.home, "fctry.db");
  restrictPrivateFile(db, true);
  for (const suffix of ["-wal", "-shm"]) restrictPrivateFile(`${db}${suffix}`);
  const raw = openStore(db);

  const handlers = new Map<string, { module: EngineModule; handler: Handler }>();
  for (const module of opts.modules) {
    for (const [name, handler] of Object.entries(module.handlers)) {
      const existing = handlers.get(name);
      if (existing !== undefined) {
        raw.close();
        throw new Error(`${name} is handled by both ${existing.module.name} and ${module.name}`);
      }
      handlers.set(name, { module, handler });
    }
  }

  // Events appended inside a transaction are delivered only after its outermost commit.
  let depth = 0;
  const pending: FactoryEvent[] = [];
  const subscribers = new Set<(event: FactoryEvent) => void>();
  let dispatch: Promise<void> = Promise.resolve();
  let closed = false;

  function deliver(events: readonly FactoryEvent[]): void {
    for (const event of events) {
      for (const fn of subscribers) {
        try {
          fn(event);
        } catch (error) {
          if (event.type !== "error.reported") recordError(engine, "daemon", error, event);
        }
      }
      for (const module of opts.modules) {
        if (module.onEvent === undefined) continue;
        const onEvent = module.onEvent.bind(module);
        dispatch = dispatch.then(async () => {
          if (closed) return;
          try {
            await onEvent(event, engine);
          } catch (error) {
            if (event.type === "error.reported") console.error(`fctry: ${module.name}`, error);
            else recordError(engine, `module:${module.name}`, error, event);
          }
        });
      }
    }
  }

  const store: Store = {
    ...raw,
    transaction<T>(fn: () => T): T {
      const mark = pending.length;
      depth += 1;
      let result: T;
      try {
        result = raw.transaction(fn);
      } catch (error) {
        depth -= 1;
        pending.length = mark;
        throw error;
      }
      depth -= 1;
      if (depth === 0) deliver(pending.splice(0));
      return result;
    },
  };

  const guards = createGuardRegistry();
  const processes = createProcessRegistry(store, guards);
  const commands = createCommandRegistry((error) => {
    recordError(engine, "daemon", error);
  });

  const skillSources = async (): Promise<SkillSource[]> => {
    const sources: SkillSource[] = [{ pluginId: CORE_PLUGIN_ID, dir: opts.corePluginDir }];
    for (const plugin of store.plugins.list()) {
      if (plugin.id === CORE_PLUGIN_ID || !plugin.enabled || plugin.state !== "enabled") continue;
      const entry = await readManifest(plugin.path).then(
        (manifest) => manifest.entrySkill === true,
        () => false,
      );
      sources.push({ pluginId: plugin.id, dir: plugin.path, entry });
    }
    return sources;
  };

  const engine: Engine = {
    home: opts.home,
    corePluginDir: opts.corePluginDir,
    version: opts.version ?? packageVersion(),
    store,
    processes,
    guards,
    gateChecks: createGateCheckRegistry(),
    briefNotes: createBriefNoteRegistry(),
    commands,
    skills: createSkillsTree(
      skillsRoot(opts.home),
      entrySkillsFile(opts.home),
      skillSources,
      (error) => {
        recordError(engine, "daemon", error);
      },
    ),
    async invoke(name: string, input: unknown, actor: Actor): Promise<unknown> {
      const plugin = isCommandName(name) ? null : commands.get(name);
      const definition: AnyCommandDefinition | undefined = isCommandName(name)
        ? definitions[name]
        : plugin?.definition;
      if (definition === undefined) {
        throw new FctryError("not_found", `Unknown command ${name}`);
      }
      const parsed = definition.input.safeParse(input ?? {});
      if (!parsed.success) throw invalidInput(parsed.error);
      if (definition.human === true && !isHuman(actor)) {
        throw new FctryError("forbidden_actor", `Only a human can run ${name}.`);
      }
      const handler = plugin?.handler ?? handlers.get(name)?.handler;
      if (handler === undefined) {
        throw new FctryError("not_found", `No handler is loaded for ${name}`);
      }
      try {
        return await handler(parsed.data, { actor, engine });
      } catch (error) {
        if (error instanceof FctryError) throw error;
        recordError(engine, plugin === null ? "daemon" : `plugin:${plugin.pluginId}`, error);
        throw new FctryError("internal", `${name} failed: ${errorMessage(error)}`);
      }
    },
    emit(event: NewEvent): FactoryEvent {
      const appended = raw.events.append(event);
      if (depth > 0) pending.push(appended);
      else deliver([appended]);
      return appended;
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
      };
    },
    async close() {
      await settled(engine);
      closed = true;
      for (const module of [...opts.modules].reverse()) {
        try {
          await module.stop?.(engine);
        } catch (error) {
          console.error(`fctry: stopping ${module.name} failed`, error);
        }
      }
      subscribers.clear();
      raw.close();
    },
  };
  dispatchQueues.set(engine, async () => {
    // Delivery can queue more delivery; wait until the queue stops growing.
    let seen: Promise<void> | null = null;
    while (seen !== dispatch) {
      seen = dispatch;
      await seen;
    }
  });

  try {
    if (store.meta.get(PRIVATE_PROOFS_KEY) === null) {
      restrictExistingProofs(opts.home);
      store.meta.set(PRIVATE_PROOFS_KEY, "1");
    }
    const manifest = await loadCoreProcesses(processes, opts.corePluginDir);
    const existing = store.plugins.get(CORE_PLUGIN_ID);
    store.plugins.upsert({
      id: CORE_PLUGIN_ID,
      scope: "builtin",
      projectId: null,
      path: opts.corePluginDir,
      version: manifest.version,
      enabled: true,
      approved: true,
      state: "enabled",
      error: null,
      loadedAt: existing?.loadedAt ?? new Date().toISOString(),
    });
    await engine.skills.rebuild();
    for (const module of opts.modules) await module.start?.(engine);
  } catch (error) {
    raw.close();
    throw error;
  }
  return engine;
}
