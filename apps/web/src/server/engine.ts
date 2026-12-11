import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EVENT_DEPTH_ENV } from "@fctry/core";
import { createEngine, modules } from "@fctry/engine";
import type { Engine } from "@fctry/engine";
import webPackage from "../../package.json" with { type: "json" };
import { createApi } from "./api.ts";
import type { DaemonApi } from "./api.ts";
import { daemonPort } from "./guard.ts";

/** Process-wide state, kept on `globalThis` so Vite HMR in dev never opens a second store. */
interface DaemonGlobals {
  __fctryEngine?: Promise<Engine>;
  __fctrySignals?: true;
}
const daemon = globalThis as typeof globalThis & DaemonGlobals;

const CORE_PLUGIN_MANIFEST = join("plugins", "core", "fctry-plugin.json");

/**
 * The root holding `plugins/core`, found above this module or above the working directory: the
 * workspace (`apps/web/src/server` under `vite dev`, `apps/web/.output/server/...` once built) or
 * the published package (`server/...`); null when there is none (then the env must name the paths).
 */
function fctryRoot(): string | null {
  for (const start of [dirname(fileURLToPath(import.meta.url)), process.cwd()]) {
    for (let dir = resolve(start); ; dir = dirname(dir)) {
      if (existsSync(join(dir, CORE_PLUGIN_MANIFEST))) return dir;
      if (dirname(dir) === dir) break;
    }
  }
  return null;
}

/**
 * The engine's migrations below `root`: `<root>/migrations` in the published package, else
 * `<root>/packages/engine/migrations` in the workspace; null when neither exists.
 */
export function migrationsDirIn(root: string): string | null {
  for (const dir of [join(root, "migrations"), join(root, "packages", "engine", "migrations")]) {
    if (existsSync(dir)) return dir;
  }
  return null;
}

function envPath(name: string): string | null {
  const value = process.env[name];
  return value === undefined || value === "" ? null : resolve(value);
}

async function openEngine(): Promise<Engine> {
  // A hook's `fctry` call may start the daemon with the hook's FCTRY_EVENT_DEPTH; every process
  // the daemon spawns (hooks, gate checks, actions) would join that hook's chain for good.
  Reflect.deleteProperty(process.env, EVENT_DEPTH_ENV);
  const root = fctryRoot();
  const corePluginDir =
    envPath("FCTRY_CORE_PLUGIN") ?? (root === null ? null : join(root, "plugins", "core"));
  if (corePluginDir === null) {
    throw new Error("No core plugin found. Set FCTRY_CORE_PLUGIN to the plugins/core directory.");
  }
  // The bundled server cannot find the migrations next to the engine's source; use the root's.
  const migrations = root === null ? null : migrationsDirIn(root);
  if (envPath("FCTRY_MIGRATIONS_DIR") === null && migrations !== null) {
    process.env.FCTRY_MIGRATIONS_DIR = migrations;
  }
  return createEngine({
    home: envPath("FCTRY_HOME") ?? join(homedir(), ".fctry"),
    corePluginDir,
    modules,
    version: webPackage.version,
  });
}

/** On SIGTERM or SIGINT: close the engine (stops gate children, closes the database), exit 0. */
function handleSignals(): void {
  if (daemon.__fctrySignals === true) return;
  daemon.__fctrySignals = true;
  let stopping = false;
  const shutdown = (): void => {
    if (stopping) return;
    stopping = true;
    const engine = daemon.__fctryEngine;
    void (async () => {
      try {
        if (engine !== undefined) await (await engine).close();
      } catch (error) {
        console.error("fctry: closing the engine failed", error);
      }
      process.exit(0);
    })();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

/** The daemon's engine, created once per process. */
export function getEngine(): Promise<Engine> {
  handleSignals();
  daemon.__fctryEngine ??= openEngine().catch((error: unknown) => {
    delete daemon.__fctryEngine;
    throw error;
  });
  return daemon.__fctryEngine;
}

/** The daemon's `/api/*` and `/mcp` handlers over the singleton engine. */
export const api: DaemonApi = createApi({ engine: getEngine, port: () => daemonPort() });
