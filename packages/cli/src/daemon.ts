import { spawn } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
} from "node:fs";
import { readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DEFAULT_PORT, daemonInfoSchema, healthSchema, portSchema } from "@fctry/core";
import type { DaemonInfo, Health } from "@fctry/core";
import { z } from "zod";
import { CliError, EXIT } from "./io.ts";
import { corePluginDir, fctryHome, homeFiles, migrationsDir, serverEntry } from "./paths.ts";

type Env = Readonly<Record<string, string | undefined>>;

const HOST = "127.0.0.1";
const START_TIMEOUT_MS = 15_000;
const POLL_MS = 150;
const STOP_TIMEOUT_MS = 10_000;

export const daemonUrl = (port: number): string => `http://${HOST}:${String(port)}`;

export const notRunningMessage = 'The fctry daemon is not running. Start it with "fctry up".';

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

/** The keys of `config.json` the CLI reads; the daemon owns the rest. */
const configPortSchema = z.object({ port: portSchema });
const jsonObjectSchema = z.record(z.string(), z.unknown());

/** The port in `config.json`, else the default. */
export async function configuredPort(home: string): Promise<number> {
  const config = configPortSchema.safeParse(await readJson(homeFiles(home).config));
  return config.success ? config.data.port : DEFAULT_PORT;
}

/** Writes `port` into `config.json`, keeping every other key. */
async function savePort(home: string, port: number): Promise<void> {
  const file = homeFiles(home).config;
  const config = jsonObjectSchema.safeParse(await readJson(file));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(
    file,
    `${JSON.stringify({ ...(config.success ? config.data : {}), port }, null, 2)}\n`,
    { mode: 0o600 },
  );
}

export async function readDaemonInfo(home: string): Promise<DaemonInfo | null> {
  const parsed = daemonInfoSchema.safeParse(await readJson(homeFiles(home).daemon));
  return parsed.success ? parsed.data : null;
}

/** `GET <url>/api/health`, or null when nothing (or not fctry) answers. */
export async function health(url: string): Promise<Health | null> {
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2_000) });
    if (!response.ok) return null;
    const parsed = healthSchema.safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export interface RunningDaemon {
  url: string;
  health: Health;
}

/** A fctry daemon of another home, on the port this home's daemon would use. */
export interface ForeignDaemon {
  url: string;
  port: number;
  /** null for a daemon of a release that does not report its home. */
  home: string | null;
}

/** `path` with symlinks resolved (`/tmp` is `/private/tmp` on macOS) when it exists. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** What answers for this home: its daemon, or a daemon of another home on its port. */
export async function lookupDaemon(
  env: Env,
): Promise<{ running: RunningDaemon | null; foreign: ForeignDaemon | null }> {
  const home = fctryHome(env);
  const info = await readDaemonInfo(home);
  const candidates: { url: string; port: number; recorded: DaemonInfo | null }[] =
    info === null ? [] : [{ url: info.url, port: info.port, recorded: info }];
  const port = await configuredPort(home);
  if (info?.url !== daemonUrl(port))
    candidates.push({ url: daemonUrl(port), port, recorded: null });
  let foreign: ForeignDaemon | null = null;
  for (const { url, port: candidatePort, recorded } of candidates) {
    const answer = await health(url);
    if (answer === null) continue;
    const ours =
      answer.home === undefined
        ? // A daemon that does not report its home is ours only as the one this home started.
          recorded !== null && recorded.pid === answer.pid
        : realPath(answer.home) === realPath(home);
    if (ours) return { running: { url, health: answer }, foreign: null };
    foreign ??= { url, port: candidatePort, home: answer.home ?? null };
  }
  return { running: null, foreign };
}

/** The daemon of this home: the one of `run/daemon.json`, else one answering on the configured port. */
export async function findDaemon(env: Env): Promise<RunningDaemon | null> {
  return (await lookupDaemon(env)).running;
}

/** Why the CLI does not use the daemon on `foreign.port`, and how to start this home's own. */
export function foreignMessage(foreign: ForeignDaemon): string {
  const owner =
    foreign.home === null
      ? "of another home (an older fctry that does not report which)"
      : `of ${foreign.home}`;
  return `Port ${String(foreign.port)} is used by the fctry daemon ${owner}. Start this home's daemon on another port: "fctry up --port <n>".`;
}

const POSIX = process.platform !== "win32";

/**
 * Opens `<home>/logs/daemon.log` for appending, readable by its owner only: the log holds the
 * daemon's diagnostics. The home is created 0700 when new and otherwise left as the user set it;
 * `logs/` is created 0700 or restricted when it is this user's and not a symlink. The log is
 * restricted to 0600 when it is this user's single regular file; a symlink the user set up is
 * written through and, like a hard link, another user's file or a file system without modes,
 * keeps its mode: restricting never stops the daemon.
 */
export function openDaemonLog(home: string, file: string): number {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const dir = dirname(file);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const info = lstatSync(dir);
    if (POSIX && !info.isSymbolicLink() && (info.mode & 0o777) !== 0o700) {
      // Checked and changed through one descriptor, so a swapped-in symlink is never followed.
      const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try {
        if (fstatSync(fd).uid === process.getuid?.()) fchmodSync(fd, 0o700);
      } catch (error) {
        if (!keepsNoModes(error)) throw error;
      } finally {
        closeSync(fd);
      }
    }
  }
  const fd = openSync(file, "a", 0o600);
  if (!POSIX || lstatSync(file).isSymbolicLink()) return fd;
  try {
    const info = fstatSync(fd);
    if (info.isFile() && info.nlink === 1 && info.uid === process.getuid?.()) {
      if ((info.mode & 0o777) !== 0o600) fchmodSync(fd, 0o600);
    }
  } catch (error) {
    if (!keepsNoModes(error)) {
      closeSync(fd);
      throw error;
    }
  }
  return fd;
}

/** A file system that refuses `fchmod` (FAT, some network mounts): the mode stays as it is. */
function keepsNoModes(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "EPERM" || code === "ENOTSUP" || code === "EOPNOTSUPP" || code === "EROFS";
}

function portFree(port: number): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const server = createServer();
  server.once("error", () => {
    resolve(false);
  });
  server.listen(port, HOST, () => {
    server.close(() => {
      resolve(true);
    });
  });
  return promise;
}

/** Spawns the daemon detached, waits for its health and writes `run/daemon.json`. */
async function startDaemon(env: Env, port: number): Promise<string> {
  const home = fctryHome(env);
  const files = homeFiles(home);
  if (!(await portFree(port))) {
    const answer = await health(daemonUrl(port));
    throw new CliError(
      EXIT.command,
      answer === null
        ? `Port ${String(port)} is in use. Run "fctry up --port <other>".`
        : foreignMessage({ url: daemonUrl(port), port, home: answer.home ?? null }),
    );
  }
  const entry = serverEntry();
  if (!existsSync(entry)) {
    throw new CliError(
      EXIT.command,
      `The daemon is not built: ${entry} is missing. Run "pnpm build".`,
    );
  }
  const log = openDaemonLog(home, files.log);
  const url = daemonUrl(port);
  let exitCode: number | null | undefined;
  try {
    const child = spawn(process.execPath, [entry], {
      cwd: home,
      detached: true,
      stdio: ["ignore", log, log],
      env: {
        ...env,
        HOST,
        PORT: String(port),
        NITRO_HOST: HOST,
        NITRO_PORT: String(port),
        FCTRY_HOME: home,
        FCTRY_CORE_PLUGIN: corePluginDir(env),
        FCTRY_MIGRATIONS_DIR: migrationsDir(env),
      },
    });
    child.once("exit", (code) => {
      exitCode = code;
    });
    child.unref();
  } finally {
    closeSync(log);
  }
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const answer = await health(url);
    if (answer !== null) {
      const info: DaemonInfo = {
        pid: answer.pid,
        port,
        url,
        version: answer.version,
        startedAt: new Date().toISOString(),
      };
      await mkdir(dirname(files.daemon), { recursive: true, mode: 0o700 });
      await writeFile(files.daemon, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 });
      return url;
    }
    if (exitCode !== undefined) {
      throw new CliError(
        EXIT.unreachable,
        `The daemon exited with code ${String(exitCode)}. See ${files.log}.`,
      );
    }
    await sleep(POLL_MS);
  }
  throw new CliError(
    EXIT.unreachable,
    `The daemon did not answer within ${String(START_TIMEOUT_MS / 1000)} s. See ${files.log}.`,
  );
}

/**
 * The URL of this home's running daemon; starts it unless `FCTRY_NO_AUTOSTART=1`. A daemon of
 * another home on its port is never used.
 */
export async function ensureDaemon(env: Env): Promise<string> {
  const { running, foreign } = await lookupDaemon(env);
  if (running !== null) return running.url;
  if (foreign !== null) throw new CliError(EXIT.unreachable, foreignMessage(foreign));
  if (env.FCTRY_NO_AUTOSTART === "1") throw new CliError(EXIT.unreachable, notRunningMessage);
  return startDaemon(env, await configuredPort(fctryHome(env)));
}

/**
 * `fctry up`: the URL of the running daemon, else starts it on `port` (saved to `config.json`
 * when given) or the configured one.
 */
export async function up(
  env: Env,
  port: number | undefined,
): Promise<{ url: string; started: boolean }> {
  const home = fctryHome(env);
  if (port !== undefined) await savePort(home, port);
  const running = await findDaemon(env);
  if (running !== null) return { url: running.url, started: false };
  return { url: await startDaemon(env, port ?? (await configuredPort(home))), started: true };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * `fctry down`: SIGTERM to the daemon of `run/daemon.json`, then removes that file. Only a
 * daemon whose `/api/health` answers with the recorded pid is signalled; a stale file is
 * removed and null returned (the daemon was not running).
 */
export async function down(env: Env): Promise<DaemonInfo | null> {
  const home = fctryHome(env);
  const info = await readDaemonInfo(home);
  if (info === null) return null;
  const answer = await health(info.url);
  const running = answer !== null && answer.pid === info.pid;
  if (running) {
    process.kill(info.pid, "SIGTERM");
    const deadline = Date.now() + STOP_TIMEOUT_MS;
    while (alive(info.pid) && Date.now() < deadline) await sleep(POLL_MS);
  }
  await rm(homeFiles(home).daemon, { force: true });
  return running ? info : null;
}

/** Opens `url` in the default browser without waiting for it. */
export function openBrowser(url: string): void {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
}
