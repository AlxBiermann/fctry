import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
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

/** The daemon of `run/daemon.json`, else one answering on the configured port. */
export async function findDaemon(env: Env): Promise<RunningDaemon | null> {
  const home = fctryHome(env);
  const info = await readDaemonInfo(home);
  const urls = [info?.url, daemonUrl(await configuredPort(home))];
  for (const url of new Set(urls)) {
    if (url === undefined) continue;
    const answer = await health(url);
    if (answer !== null) return { url, health: answer };
  }
  return null;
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
    throw new CliError(
      EXIT.command,
      `Port ${String(port)} is in use. Run "fctry up --port <other>".`,
    );
  }
  const entry = serverEntry();
  if (!existsSync(entry)) {
    throw new CliError(
      EXIT.command,
      `The daemon is not built: ${entry} is missing. Run "pnpm build".`,
    );
  }
  mkdirSync(dirname(files.log), { recursive: true });
  const log = openSync(files.log, "a");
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
      await mkdir(dirname(files.daemon), { recursive: true });
      await writeFile(files.daemon, `${JSON.stringify(info, null, 2)}\n`);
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

/** The URL of the running daemon; starts it unless `FCTRY_NO_AUTOSTART=1`. */
export async function ensureDaemon(env: Env): Promise<string> {
  const running = await findDaemon(env);
  if (running !== null) return running.url;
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
