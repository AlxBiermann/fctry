import type { Readable, Writable } from "node:stream";
import * as prompts from "@clack/prompts";
import { findDaemon, up } from "./daemon.ts";
import {
  HARNESSES,
  SETUP_HARNESSES,
  detectHarnesses,
  manualMcp,
  registerMcp,
  tildePath,
} from "./harnesses.ts";
import type { SetupHarness, StepResult } from "./harnesses.ts";
import { CliError, EXIT, usageError, writeLine } from "./io.ts";
import type { Io } from "./io.ts";
import { logo } from "./logo.ts";
import { VERSION } from "./paths.ts";
import {
  claudePluginDirs,
  daemonPort,
  mcpUrl,
  writeAgentSkills,
  writeClaudePlugin,
} from "./skills.ts";
import type { ClaudePlugin } from "./skills.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** The flags of `fctry setup`. */
export interface SetupOptions {
  harness?: SetupHarness[];
  register: boolean;
  start: boolean;
  yes?: boolean;
  /** Say what would be written and run, and change nothing. */
  dryRun?: boolean;
}

/** What to set up, from the answers or from the flags. */
interface Choices {
  harnesses: SetupHarness[];
  register: boolean;
  start: boolean;
  dryRun: boolean;
}

/** Runs one step and shows it: a spinner in the wizard, a line otherwise. */
type Step = (title: string, work: () => Promise<StepResult>) => Promise<StepResult>;

/** A thrown error as a failed step instead of an aborted setup. */
export async function guarded(work: () => Promise<StepResult>): Promise<StepResult> {
  try {
    return await work();
  } catch (error) {
    return { state: "failed", text: (error as Error).message };
  }
}

/** Writes the skills, registers the MCP server and starts the daemon, as `choices` say. */
async function apply(choices: Choices, env: Env, step: Step): Promise<StepResult[]> {
  const results: StepResult[] = [];
  let plugin: ClaudePlugin | null = null;
  const { dryRun } = choices;
  if (choices.harnesses.includes("claude") && dryRun) {
    const dirs = claudePluginDirs(env);
    plugin = { ...dirs, skills: [] };
    results.push({
      state: "planned",
      text: `Claude Code: would write the fctry plugin to ${tildePath(dirs.dir, env)}`,
    });
  } else if (choices.harnesses.includes("claude")) {
    results.push(
      await step("Writing the Claude Code plugin", () =>
        guarded(async () => {
          const written = await writeClaudePlugin(env);
          plugin = written;
          return {
            state: "done",
            text: `Claude Code: wrote the fctry plugin to ${tildePath(written.dir, env)}`,
          };
        }),
      ),
    );
  }
  const readers = choices.harnesses.filter((id) => HARNESSES[id].skills === "agents");
  if (readers.length > 0 && dryRun) {
    const titles = readers.map((id) => HARNESSES[id].title).join(", ");
    results.push({
      state: "planned",
      text: `Would write the entry skills to ~/.agents/skills for ${titles}`,
    });
  } else if (readers.length > 0) {
    results.push(
      await step("Writing the entry skills", () =>
        guarded(async () => {
          const { root } = await writeAgentSkills(env);
          const titles = readers.map((id) => HARNESSES[id].title).join(", ");
          return {
            state: "done",
            text: `Wrote the entry skills to ${tildePath(root, env)} for ${titles}`,
          };
        }),
      ),
    );
  }

  const url = mcpUrl(await daemonPort(env));
  for (const id of choices.harnesses) {
    const result = choices.register
      ? await step(`${HARNESSES[id].title}: adding the MCP server`, () =>
          guarded(() => registerMcp(id, url, plugin, env, dryRun)),
        )
      : { state: "todo" as const, text: manualMcp(id, url, plugin, env) };
    results.push(result);
  }

  const running = await findDaemon(env);
  if (running !== null) {
    results.push(
      await step("Looking for the daemon", () =>
        Promise.resolve({ state: "done", text: `The daemon runs at ${running.url}` }),
      ),
    );
  } else if (choices.start && dryRun) {
    results.push({ state: "planned", text: "Would start the daemon" });
  } else if (choices.start) {
    results.push(
      await step("Starting the daemon", () =>
        guarded(async () => {
          const daemon = await up(env, undefined);
          return { state: "done", text: `The daemon runs at ${daemon.url}` };
        }),
      ),
    );
  } else {
    results.push({ state: "todo", text: "Start the daemon: fctry up" });
  }
  return results;
}

/** What to do once setup is through. */
function nextSteps(harnesses: readonly SetupHarness[]): string[] {
  const lines = ["Add a repository:  fctry project add <path>", "Open the board:    fctry open"];
  if (harnesses.includes("claude")) lines.push("In Claude Code:    /fctry:start <task id>");
  if (harnesses.some((id) => HARNESSES[id].skills === "agents")) {
    lines.push("In other agents:   use the fctry-start skill with a task id");
  }
  return lines;
}

function cancelled(): never {
  throw new CliError(EXIT.command, "Setup cancelled.");
}

/** The wizard: logo, questions, then the steps with spinners. Needs a terminal on both ends. */
async function wizard(io: Io, options: SetupOptions): Promise<StepResult[]> {
  const { env } = io;
  const common = {
    input: io.stdin as unknown as Readable,
    output: io.stdout as unknown as Writable,
  };
  io.stdout.write(logo(env.NO_COLOR === undefined && env.TERM !== "dumb"));
  prompts.intro(`Set up fctry ${VERSION}`, common);

  const detected = detectHarnesses(env);
  const harnesses = await prompts.multiselect<SetupHarness>({
    ...common,
    message: "Which harnesses should fctry work with?",
    options: SETUP_HARNESSES.map((id) => ({
      value: id,
      label: HARNESSES[id].title,
      ...(detected.includes(id)
        ? { hint: "found" }
        : id === "agents"
          ? { hint: "skills in ~/.agents/skills, MCP server by hand" }
          : {}),
    })),
    initialValues: options.harness ?? detected,
    required: true,
  });
  if (prompts.isCancel(harnesses)) cancelled();

  if (harnesses.includes("claude")) {
    prompts.log.info(
      "Claude Code gets the fctry plugin: the entry skills and the MCP server in one.",
      common,
    );
  }
  const register = await prompts.confirm({
    ...common,
    message: "Add the fctry MCP server to them now?",
    initialValue: options.register,
  });
  if (prompts.isCancel(register)) cancelled();

  let start = false;
  if ((await findDaemon(env)) === null) {
    const answer = await prompts.confirm({
      ...common,
      message: "Start the fctry daemon now?",
      initialValue: options.start,
    });
    if (prompts.isCancel(answer)) cancelled();
    start = answer;
  }

  const choices = { harnesses, register, start, dryRun: false };
  const results = await apply(choices, env, async (title, work) => {
    const spinner = prompts.spinner(common);
    spinner.start(title);
    const result = await work();
    if (result.state === "failed") spinner.error(result.text);
    else spinner.stop(result.text);
    return result;
  });

  const todo = results.filter((result) => result.state === "todo").map((result) => result.text);
  if (todo.length > 0) prompts.note(todo.join("\n"), "Still to do", common);
  prompts.note(nextSteps(harnesses).join("\n"), "Next steps", common);
  prompts.outro(
    results.some((result) => result.state === "failed")
      ? "Set up, with problems: see the lines marked above."
      : "fctry is set up.",
    common,
  );
  return results;
}

export const MARK = { done: "✔", failed: "✖", todo: "-", planned: "→" } as const;

/** Without questions: the flags, else the harnesses found, and one line per step. */
async function unattended(io: Io, options: SetupOptions): Promise<StepResult[]> {
  const harnesses = options.harness ?? detectHarnesses(io.env);
  if (harnesses.length === 0) {
    throw usageError(`No harness found. Name one with --harness <${SETUP_HARNESSES.join("|")}>.`);
  }
  const dryRun = options.dryRun === true;
  const results = await apply(
    { harnesses, register: options.register, start: options.start, dryRun },
    io.env,
    async (_title, work) => {
      const result = await work();
      if (result.state !== "todo") writeLine(io.stdout, `${MARK[result.state]} ${result.text}`);
      return result;
    },
  );
  for (const result of results) {
    if (result.state === "todo") writeLine(io.stdout, `${MARK.todo} ${result.text}`);
  }
  writeLine(
    io.stdout,
    dryRun
      ? "\nDry run: nothing was written or run."
      : ["", "Next steps:", ...nextSteps(harnesses).map((line) => `  ${line}`)].join("\n"),
  );
  return results;
}

/**
 * `fctry setup`: the wizard in a terminal, else (or with `--yes` or `--dry-run`) the same steps
 * without questions. Exits 1 when a step failed.
 */
export async function setup(io: Io, options: SetupOptions): Promise<void> {
  const terminal = io.stdin.isTTY === true && io.stdout.isTTY === true;
  const unasked = options.yes === true || options.dryRun === true;
  if (!terminal && !unasked) {
    throw usageError(
      "fctry setup asks its questions in a terminal; pass --yes to take the defaults.",
    );
  }
  const results = unasked ? await unattended(io, options) : await wizard(io, options);
  if (results.some((result) => result.state === "failed")) {
    throw new CliError(EXIT.command, "fctry setup finished with problems.");
  }
}
