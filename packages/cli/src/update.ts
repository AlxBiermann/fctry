import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { NPM_PACKAGE, compareVersions, fetchLatestVersion } from "@fctry/core";
import { down, lookupDaemon, up } from "./daemon.ts";
import { onPath, pluginInstalled, runArgv, tildePath } from "./harnesses.ts";
import type { StepResult } from "./harnesses.ts";
import { CliError, EXIT, commandError, writeLine } from "./io.ts";
import type { Io } from "./io.ts";
import { VERSION, packagedRoot, userHome } from "./paths.ts";
import { MARK, guarded } from "./setup.ts";
import { claudePluginDirs, writeAgentSkills, writeClaudePlugin } from "./skills.ts";

type Env = Readonly<Record<string, string | undefined>>;

const run = promisify(execFile);

/** The flags of `fctry update`. */
export interface UpdateOptions {
  check?: boolean;
  install: boolean;
  restart: boolean;
}

/** What `update` takes from outside: the installed package's directory and the registry. */
export interface UpdateDeps {
  /** The installed package's directory, null when fctry runs from a checkout. */
  packageRoot: string | null;
  latestVersion: () => Promise<string>;
}

const PROBLEMS = "fctry update finished with problems.";

/**
 * The command that installs `spec` globally with the package manager owning the package at
 * `root`, or null when the layout is not one of a known global install.
 */
export function installerFor(root: string, spec: string): string[] | null {
  const path = root.replaceAll("\\", "/");
  if (path.includes("/.pnpm/")) return ["pnpm", "add", "-g", spec];
  if (path.includes("/.bun/")) return ["bun", "add", "-g", spec];
  if (path.includes("/_npx/")) return null;
  if (path.endsWith(`/node_modules/${NPM_PACKAGE}`)) return ["npm", "install", "-g", spec];
  return null;
}

async function latestRelease(deps: UpdateDeps): Promise<string> {
  try {
    return await deps.latestVersion();
  } catch (error) {
    throw commandError(
      `Could not read the newest release from the npm registry: ${(error as Error).message}. Install it yourself, then run "fctry update --no-install".`,
    );
  }
}

/** The daemon of this home on `VERSION`: restarted when it runs another version. */
async function syncDaemon(env: Env, restart: boolean): Promise<StepResult> {
  const { running } = await lookupDaemon(env);
  if (running === null) {
    return { state: "done", text: `The daemon is not running; "fctry up" starts ${VERSION}` };
  }
  const { url } = running;
  const old = running.health.version;
  if (old === VERSION) return { state: "done", text: `The daemon at ${url} runs ${VERSION}` };
  if (!restart) {
    return { state: "todo", text: `Restart the daemon to run ${VERSION}: fctry down && fctry up` };
  }
  const stopped = await down(env);
  if (stopped === null) {
    return {
      state: "failed",
      text: `The daemon at ${url} (pid ${String(running.health.pid)}) runs ${old}, but this home did not start it. Stop it, then run "fctry up".`,
    };
  }
  const started = await up(env, undefined);
  return { state: "done", text: `Restarted the daemon: ${old} → ${VERSION} at ${started.url}` };
}

/** Rewrites the Claude Code plugin and has Claude Code take the new version. */
async function syncClaude(env: Env): Promise<StepResult> {
  const { dir } = await writeClaudePlugin(env);
  if (!(await pluginInstalled(env))) {
    return { state: "done", text: `Claude Code: wrote the fctry plugin to ${tildePath(dir, env)}` };
  }
  if (onPath("claude", env) === null) {
    return {
      state: "todo",
      text: "Claude Code: run claude plugin marketplace update fctry && claude plugin update fctry@fctry",
    };
  }
  for (const argv of [
    ["claude", "plugin", "marketplace", "update", "fctry"],
    ["claude", "plugin", "update", "fctry@fctry"],
  ]) {
    const result = await runArgv(argv, env);
    if (result.state === "failed") return result;
  }
  return {
    state: "done",
    text: `Claude Code: updated the fctry plugin to ${VERSION}; restart Claude Code to load it`,
  };
}

/** Brings the daemon and the entry skills of every harness that has them to `VERSION`. */
async function sync(io: Io, options: UpdateOptions): Promise<void> {
  const env = io.env;
  const results: StepResult[] = [];
  const step = async (work: () => Promise<StepResult>): Promise<void> => {
    const result = await guarded(work);
    writeLine(io.stdout, `${MARK[result.state]} ${result.text}`);
    results.push(result);
  };
  // First: the daemon rebuilds `<home>/run/skills`, where the entry skills of plugins come from.
  await step(() => syncDaemon(env, options.restart));
  const claude = existsSync(join(claudePluginDirs(env).dir, ".claude-plugin/plugin.json"));
  if (claude) await step(() => syncClaude(env));
  const agents = existsSync(join(userHome(env), ".agents/skills/fctry-start/SKILL.md"));
  if (agents) {
    await step(async () => {
      const { root, files } = await writeAgentSkills(env);
      return {
        state: "done",
        text: `Wrote ${String(files.length)} entry skills to ${tildePath(root, env)}`,
      };
    });
  }
  if (!claude && !agents) {
    await step(() =>
      Promise.resolve({
        state: "todo",
        text: 'No harness has the fctry entry skills yet. Run "fctry setup".',
      }),
    );
  }
  if (results.some((result) => result.state === "failed")) {
    throw new CliError(EXIT.command, PROBLEMS);
  }
  writeLine(io.stdout, `fctry ${VERSION} is up to date.`);
}

/** Installs `latest` with the package manager owning this copy, then hands over to the new binary. */
async function install(
  io: Io,
  options: UpdateOptions,
  latest: string,
  packageRoot: string | null,
): Promise<void> {
  const env = io.env;
  const spec = `${NPM_PACKAGE}@${latest}`;
  if (packageRoot === null) {
    throw commandError(
      'This fctry runs from a checkout. Update it with git pull, pnpm install and pnpm build, then run "pnpm fctry update --no-install".',
    );
  }
  const manual = `Install ${spec} yourself, then run "fctry update --no-install".`;
  const argv = installerFor(packageRoot, spec);
  if (argv === null) {
    throw commandError(`fctry cannot tell how this copy was installed (${packageRoot}). ${manual}`);
  }
  const [installer = ""] = argv;
  if (onPath(installer, env) === null) throw commandError(`${installer} is not on PATH. ${manual}`);
  writeLine(io.stdout, `Installing ${spec} with ${installer} …`);
  const installed = await runArgv(argv, env, undefined, 300_000);
  if (installed.state === "failed") throw commandError(installed.text);

  const bin = onPath("fctry", env);
  let got = "";
  if (bin !== null) {
    try {
      got = (await run(bin, ["--version"], { env, timeout: 10_000 })).stdout.trim();
    } catch (error) {
      got = `an error (${(error as Error).message})`;
    }
  }
  if (bin === null || got !== latest) {
    const found = bin === null ? " was not found" : ` (${bin}) reports ${got}`;
    throw commandError(
      `Installed ${spec}, but "fctry" on PATH${found}. Run that installation's "fctry update --no-install" yourself.`,
    );
  }
  writeLine(io.stdout, `✔ Installed fctry ${latest}`);
  // This process runs the old release: the new binary brings the daemon and the skills to it.
  const args = ["update", "--no-install", ...(options.restart ? [] : ["--no-restart"])];
  try {
    const { stdout, stderr } = await run(bin, args, { env, timeout: 120_000 });
    io.stdout.write(stdout);
    io.stderr.write(stderr);
  } catch (error) {
    const { stdout, stderr } = error as { stdout?: string; stderr?: string };
    io.stdout.write(stdout ?? "");
    io.stderr.write(stderr ?? "");
    throw new CliError(EXIT.command, PROBLEMS);
  }
}

/**
 * `fctry update`: installs the newest release, restarts the daemon onto it and rewrites the entry
 * skills of every harness that has them. `--check` only reports; `--no-install` only syncs.
 */
export async function update(
  io: Io,
  options: UpdateOptions,
  deps: UpdateDeps = { packageRoot: packagedRoot(), latestVersion: fetchLatestVersion },
): Promise<void> {
  if (options.check === true) {
    const latest = await latestRelease(deps);
    writeLine(
      io.stdout,
      compareVersions(VERSION, latest) < 0
        ? `fctry ${VERSION} is installed, ${latest} is available. Run "fctry update".`
        : `fctry ${VERSION} is installed; the newest release is ${latest}.`,
    );
    return;
  }
  if (options.install) {
    const latest = await latestRelease(deps);
    if (compareVersions(VERSION, latest) < 0) {
      await install(io, options, latest, deps.packageRoot);
      return;
    }
    writeLine(
      io.stdout,
      `${MARK.done} fctry ${VERSION} is installed; the newest release is ${latest}`,
    );
  }
  await sync(io, options);
}
