import { INSTALL_HARNESSES, definitions, portSchema } from "@fctry/core";
import type { InstallHarness } from "@fctry/core";
import { Argument, Command, CommanderError, Option } from "commander";
import { COMPLETION_SHELLS, completionScript } from "./completion.ts";
import type { CompletionShell } from "./completion.ts";
import { doctor } from "./doctor.ts";
import {
  down,
  ensureDaemon,
  foreignMessage,
  lookupDaemon,
  notRunningMessage,
  openBrowser,
  up,
} from "./daemon.ts";
import { addRegistryCommands, outputMode, outputOption } from "./generate.ts";
import { CliError, EXIT, usageError, writeLine } from "./io.ts";
import type { Io } from "./io.ts";
import { SETUP_HARNESSES } from "./harnesses.ts";
import type { SetupHarness } from "./harnesses.ts";
import { VERSION } from "./paths.ts";
import { setup } from "./setup.ts";
import { update } from "./update.ts";
import type { UpdateOptions } from "./update.ts";
import { daemonPort, installSkills, mcpConfigText } from "./skills.ts";

function parsePort(value: string): number {
  const port = portSchema.safeParse(Number(value));
  if (!port.success || value.trim() === "") {
    throw usageError(`--port: expected a port from 1 to 65535, got "${value}"`);
  }
  return port.data;
}

/** The `fctry` program writing to `io`; errors surface as exceptions (see `main`). */
export function createProgram(io: Io): Command {
  const program = new Command("fctry")
    .description("Delegate and track work in the local fctry factory")
    .version(VERSION)
    .exitOverride()
    .configureOutput({
      writeOut: (text) => io.stdout.write(text),
      writeErr: (text) => io.stderr.write(text),
    });

  program
    .command("up")
    .description("Start the daemon (when it is not running) and open the web UI")
    .option("--port <n>", "port to start on; saved to config.json", parsePort)
    .option("--no-open", "do not open the browser")
    .action(async (options: { port?: number; open: boolean }) => {
      const daemon = await up(io.env, options.port);
      if (daemon.started && options.open) openBrowser(daemon.url);
      writeLine(io.stdout, daemon.url);
    });

  program
    .command("down")
    .description("Stop the daemon")
    .action(async () => {
      const info = await down(io.env);
      writeLine(
        io.stdout,
        info === null
          ? "The fctry daemon is not running."
          : `Stopped the fctry daemon (pid ${String(info.pid)}).`,
      );
    });

  program
    .command("status")
    .description("Print the daemon's URL, or exit 3 when it is not running")
    .addOption(outputOption())
    .action(async (options: Record<string, unknown>) => {
      const { running: daemon, foreign } = await lookupDaemon(io.env);
      if (daemon === null) {
        throw new CliError(
          EXIT.unreachable,
          foreign === null ? notRunningMessage : foreignMessage(foreign),
        );
      }
      const status = { url: daemon.url, version: daemon.health.version, pid: daemon.health.pid };
      writeLine(
        io.stdout,
        outputMode(options, io) === "json" ? JSON.stringify(status, null, 2) : daemon.url,
      );
    });

  program
    .command("open")
    .description("Open the web UI in the browser")
    .action(async () => {
      const url = await ensureDaemon(io.env);
      openBrowser(url);
      writeLine(io.stdout, url);
    });

  const mcp = program
    .command("mcp")
    .description("Serve the fctry MCP server over stdio")
    .action(async () => {
      const url = await ensureDaemon(io.env);
      // Deferred: the MCP SDK is loaded only by this long-running command, not by every call.
      const { runStdio } = await import("@fctry/mcp");
      await runStdio({ rpcUrl: `${url}/api/rpc` });
    });
  mcp
    .command("config")
    .description("Print the HTTP and stdio MCP config snippets")
    .action(async () => {
      writeLine(io.stdout, mcpConfigText(await daemonPort(io.env)));
    });

  program
    .command("skills")
    .description("Install the fctry entry skills into an agent harness")
    .command("install")
    .description("Write the entry skills and the MCP config for a harness")
    .addOption(
      new Option("--harness <harness>", "the harness to install for")
        .choices(INSTALL_HARNESSES)
        .makeOptionMandatory(),
    )
    .action(async (options: { harness: InstallHarness }) => {
      writeLine(io.stdout, await installSkills(options.harness, io.env));
    });

  program
    .command("setup")
    .description("Set fctry up for your agent harnesses: skills, MCP server and daemon")
    .addOption(
      new Option("--harness <id...>", "harnesses to set up (default: the ones found)").choices(
        SETUP_HARNESSES,
      ),
    )
    .option("--no-register", "write the skills, but leave the MCP server to you")
    .option("--no-start", "do not start the daemon")
    .option("-y, --yes", "take the defaults and the flags without asking")
    .option("--dry-run", "print what setup would write and run, and change nothing")
    .action(
      async (options: {
        harness?: SetupHarness[];
        register: boolean;
        start: boolean;
        yes?: boolean;
        dryRun?: boolean;
      }) => {
        await setup(io, options);
      },
    );

  program
    .command("update")
    .description(
      "Install the newest fctry release, then bring the daemon and the entry skills to it",
    )
    .option("--check", "only say whether a newer release exists")
    .option(
      "--no-install",
      "skip the install; only restart the daemon and rewrite the entry skills",
    )
    .option("--no-restart", "leave a running daemon on its old version")
    .action(async (options: UpdateOptions) => {
      await update(io, options);
    });

  program
    .command("doctor")
    .description(
      "Check Node, git, the daemon, the agent harnesses, plugins, open errors and each project's gate file",
    )
    .action(async () => {
      const report = await doctor(io.env);
      writeLine(io.stdout, report.text);
      if (!report.ok) throw new CliError(EXIT.command, "fctry doctor found problems.");
    });

  addRegistryCommands(program, definitions, io);

  program
    .command("completion")
    .description("Print the shell completion script of fctry")
    .addArgument(new Argument("<shell>", "the shell to complete in").choices(COMPLETION_SHELLS))
    .addHelpText(
      "after",
      "\nLoad it in the current shell:\n  bash  source <(fctry completion bash)\n  zsh   source <(fctry completion zsh)\n  fish  fctry completion fish | source",
    )
    .action((shell: CompletionShell) => {
      io.stdout.write(completionScript(program, shell));
    });
  return program;
}

/** What `fctry` without arguments prints after the help. */
export const SETUP_HINT = 'New to fctry? Run "fctry setup" to set it up for your agent harnesses.';

/**
 * Runs `fctry <argv>` and returns its exit code: 0 ok, 1 command error, 2 usage (also input the
 * daemon refuses as invalid_input), 3 unreachable.
 */
export async function main(argv: readonly string[], io: Io): Promise<number> {
  try {
    const program = createProgram(io);
    if (argv.length === 0) {
      program.outputHelp();
      writeLine(io.stdout, `\n${SETUP_HINT}`);
      return EXIT.ok;
    }
    await program.parseAsync([...argv], { from: "user" });
    return EXIT.ok;
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode === 0 ? EXIT.ok : EXIT.usage;
    if (error instanceof CliError) {
      writeLine(io.stderr, error.message);
      return error.exitCode;
    }
    throw error;
  }
}
