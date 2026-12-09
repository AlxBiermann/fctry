import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import packageJson from "../package.json" with { type: "json" };

/** The CLI version, also written into the harness plugin manifest. */
export const VERSION: string = packageJson.version;

/** The workspace root in a checkout (`packages/cli/src` is three levels below it). */
const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

type Env = Readonly<Record<string, string | undefined>>;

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

/** The built daemon: the Nitro output of `apps/web`. */
export function serverEntry(): string {
  return join(workspaceRoot, "apps/web/.output/server/index.mjs");
}

/** The built-in `core` plugin: `FCTRY_CORE_PLUGIN`, else the workspace's `plugins/core`. */
export function corePluginDir(env: Env): string {
  const dir = env.FCTRY_CORE_PLUGIN;
  return dir !== undefined && dir !== "" ? resolve(dir) : join(workspaceRoot, "plugins/core");
}

/** The Store's SQL migrations: `FCTRY_MIGRATIONS_DIR`, else the workspace's engine migrations. */
export function migrationsDir(env: Env): string {
  const dir = env.FCTRY_MIGRATIONS_DIR;
  return dir !== undefined && dir !== ""
    ? resolve(dir)
    : join(workspaceRoot, "packages/engine/migrations");
}

/** The files of the home directory the CLI reads and writes. */
export function homeFiles(home: string) {
  return {
    config: join(home, "config.json"),
    daemon: join(home, "run/daemon.json"),
    log: join(home, "logs/daemon.log"),
    harness: join(home, "harness"),
  };
}
