import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import packageJson from "../package.json" with { type: "json" };

/** The CLI version, also written into the harness plugin manifest and the packaged `package.json`. */
export const VERSION: string = packageJson.version;

type Env = Readonly<Record<string, string | undefined>>;

/** Where the daemon, the core plugin and the migrations live. */
interface Layout {
  server: string;
  corePlugin: string;
  migrations: string;
  /** The installed package's directory with symlinks resolved; null in a checkout. */
  packaged: string | null;
}

/**
 * The packaged CLI is `<root>/bin/fctry.mjs` beside `<root>/server/index.mjs`; in a checkout this
 * module is `packages/cli/src/paths.ts`, three levels below the workspace root.
 */
function findLayout(): Layout {
  const here = dirname(fileURLToPath(import.meta.url));
  const packageRoot = resolve(here, "..");
  const packagedServer = join(packageRoot, "server", "index.mjs");
  if (existsSync(packagedServer)) {
    return {
      server: packagedServer,
      corePlugin: join(packageRoot, "plugins", "core"),
      migrations: join(packageRoot, "migrations"),
      packaged: realpathSync(packageRoot),
    };
  }
  const workspaceRoot = resolve(here, "../../..");
  return {
    server: join(workspaceRoot, "apps", "web", ".output", "server", "index.mjs"),
    corePlugin: join(workspaceRoot, "plugins", "core"),
    migrations: join(workspaceRoot, "packages", "engine", "migrations"),
    packaged: null,
  };
}

const layout = findLayout();

/** The user's home directory; `HOME` wins so tests and sandboxes can redirect it. */
export function userHome(env: Env): string {
  const home = env.HOME;
  return home !== undefined && home !== "" ? home : homedir();
}

/** `FCTRY_HOME`, else `~/.fctry`. */
export function fctryHome(env: Env): string {
  const home = env.FCTRY_HOME;
  return home !== undefined && home !== "" ? resolve(home) : join(userHome(env), ".fctry");
}

/** The built daemon: `<root>/server/index.mjs` when packaged, else the Nitro output of `apps/web`. */
export function serverEntry(): string {
  return layout.server;
}

/** The directory of the installed package (symlinks resolved), or null when run from a checkout. */
export function packagedRoot(): string | null {
  return layout.packaged;
}

/** The built-in `core` plugin: `FCTRY_CORE_PLUGIN`, else the package's or workspace's `plugins/core`. */
export function corePluginDir(env: Env): string {
  const dir = env.FCTRY_CORE_PLUGIN;
  return dir !== undefined && dir !== "" ? resolve(dir) : layout.corePlugin;
}

/** The Store's SQL migrations: `FCTRY_MIGRATIONS_DIR`, else the package's or the engine's migrations. */
export function migrationsDir(env: Env): string {
  const dir = env.FCTRY_MIGRATIONS_DIR;
  return dir !== undefined && dir !== "" ? resolve(dir) : layout.migrations;
}

/** The files of the home directory the CLI reads and writes. */
export function homeFiles(home: string) {
  return {
    config: join(home, "config.json"),
    daemon: join(home, "run/daemon.json"),
    log: join(home, "logs/daemon.log"),
    harness: join(home, "harness"),
    /** The engine's materialised skill tree, `<pluginId>/<skillName>/`. */
    skills: join(home, "run/skills"),
    /** The ids of the enabled plugins with an entry skill, written by the engine. */
    entrySkills: join(home, "run/entry-skills.json"),
  };
}
