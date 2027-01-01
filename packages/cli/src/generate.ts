import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import * as prompts from "@clack/prompts";
import { EVENT_DEPTH_ENV, formatErrorBody, invalidInput } from "@fctry/core";
import type { AnyCommandDefinition, CommandName } from "@fctry/core";
import { Command, InvalidArgumentError, Option } from "commander";
import { z } from "zod";
import { ensureDaemon } from "./daemon.ts";
import { formatText } from "./format.ts";
import { commandError, readAll, usageError, writeLine } from "./io.ts";
import type { Io } from "./io.ts";
import { cliActor } from "./actor.ts";
import { callRpc } from "./rpc.ts";

/** How a command-line string becomes an input value. */
type ValueKind = "string" | "number" | "boolean" | "json";

export interface InputField {
  key: string;
  /** `--kebab-case` flag of the key. */
  flag: string;
  kind: ValueKind | "array";
  /** The kind of each item of an array. */
  element: ValueKind;
  optional: boolean;
  /** The field's `.describe()` text: the option help. */
  description: string;
  /** The allowed values of an enum field (of each item of an array). */
  choices: readonly string[] | null;
}

type GroupOf<N extends string> = N extends `${infer G}.${string}` ? G : never;

/** The help line of each command group, `fctry <group> --help` and `fctry --help`. */
const GROUP_DESCRIPTIONS: Readonly<Record<GroupOf<CommandName>, string>> = {
  project: "Add, list and change the git repositories fctry works on",
  task: "Create, find and move tasks through the stages of their process",
  spec: "Read, write and freeze a task's spec",
  decision: "Record a task's decisions, ask open questions and answer them",
  gate: "Set up a project's gate, run it on a task and read its runs",
  proof: "Run and attach the proof of a task's criteria",
  review: "Submit, read and resolve the findings of a task's review",
  feedback: "Bring in feedback on a task (PR comments, CI notes) and mark it addressed",
  pr: "Report a task's pull request",
  diff: "Show what a task changed against its merge base",
  plugin: "Add, approve, enable and remove plugins, and run their actions",
  signal: "Tell the plugins that a task or a board was opened",
  skill: "List and read the skills of the enabled plugins",
  correction: "Record corrected mistakes and the rules that now prevent them",
  error: "Report, list and resolve errors that stopped work",
  dashboard: "Home: what needs you, what is in flight, the last days",
  board: "One area's board with its columns and cards",
  stats: "Flow statistics: throughput, lead time, review and gate rates",
  agent: "Start, inspect and control task agents",
  t3: "Connect this daemon to T3 Code on the same machine",
  herdr: "Launch and focus task agents in herdr",
  release: "The running fctry version and the newest release",
  settings: "Read and change the daemon settings",
};

/**
 * Input keys that name a file or directory on the caller's machine; a relative value is
 * resolved against the caller's working directory before it reaches the daemon.
 */
const LOCAL_PATH_KEYS: Readonly<Record<string, readonly string[]>> = {
  "project.add": ["path"],
  "project.browse": ["path"],
  "plugin.add": ["path"],
  "plugin.validate": ["path"],
  "proof.attach": ["path"],
  "task.start": ["cwd"],
  "task.pause": ["cwd"],
};

export const kebab = (key: string): string => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** `schema` without its wrappers, whether one made it optional, and the outermost description. */
function peel(schema: z.ZodType): { schema: z.ZodType; optional: boolean; description: string } {
  let current = schema;
  let optional = false;
  let description = "";
  for (;;) {
    description ||= current.description ?? "";
    if (
      current instanceof z.ZodOptional ||
      current instanceof z.ZodDefault ||
      current instanceof z.ZodPrefault
    ) {
      optional = true;
      current = current.unwrap() as z.ZodType;
    } else if (current instanceof z.ZodNullable || current instanceof z.ZodReadonly) {
      current = current.unwrap() as z.ZodType;
    } else if (current instanceof z.ZodPipe) {
      current = current.in as z.ZodType;
    } else {
      return { schema: current, optional, description };
    }
  }
}

function valueKind(schema: z.ZodType): ValueKind {
  const inner = peel(schema).schema;
  switch (inner.def.type) {
    case "string":
    case "enum":
    case "template_literal":
      return "string";
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "literal":
      return inner instanceof z.ZodLiteral &&
        [...inner.values].every((value) => typeof value === "string")
        ? "string"
        : "json";
    default:
      return "json";
  }
}

/** The string values an enum or string literal field allows, else null. */
function choicesOf(schema: z.ZodType): string[] | null {
  const inner = peel(schema).schema;
  if (inner instanceof z.ZodEnum) return inner.options.map(String);
  if (inner instanceof z.ZodLiteral && [...inner.values].every((v) => typeof v === "string")) {
    return [...inner.values].map(String);
  }
  return null;
}

/** The top-level keys of a command's input with how each is given on the command line. */
export function inputFields(definition: AnyCommandDefinition): InputField[] {
  const input = peel(definition.input).schema;
  if (!(input instanceof z.ZodObject)) return [];
  return Object.entries(input.shape as Record<string, z.ZodType>).map(([key, field]) => {
    const { schema, optional, description } = peel(field);
    const array = schema instanceof z.ZodArray;
    return {
      key,
      flag: `--${kebab(key)}`,
      kind: array ? "array" : valueKind(schema),
      element: array ? valueKind(schema.element as z.ZodType) : "json",
      optional,
      description,
      choices: choicesOf(array ? (schema.element as z.ZodType) : schema),
    };
  });
}

/** `@path` reads the file (relative to `cwd`); anything else is the value itself. */
async function expandFile(raw: string, cwd: string, label: string): Promise<string> {
  if (!raw.startsWith("@") || raw.length === 1) return raw;
  const file = resolve(cwd, raw.slice(1));
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    throw usageError(`${label}: cannot read ${file}: ${(error as Error).message}`);
  }
}

function convert(text: string, kind: ValueKind, label: string): unknown {
  switch (kind) {
    case "string":
      return text;
    case "number": {
      const number = text.trim() === "" ? Number.NaN : Number(text);
      if (Number.isNaN(number)) throw usageError(`${label}: expected a number, got "${text}"`);
      return number;
    }
    case "boolean":
      if (text === "true") return true;
      if (text === "false") return false;
      throw usageError(`${label}: expected true or false, got "${text}"`);
    case "json":
      try {
        return JSON.parse(text) as unknown;
      } catch (error) {
        throw usageError(`${label}: invalid JSON: ${(error as Error).message}`);
      }
  }
}

/** The JSON object of `--json <json|@file|->`. */
async function readJsonOption(raw: string, io: Io): Promise<Record<string, unknown>> {
  const text = raw === "-" ? await readAll(io.stdin) : await expandFile(raw, io.cwd, "--json");
  const value = convert(text, "json", "--json");
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw usageError("--json: expected a JSON object");
  }
  return value as Record<string, unknown>;
}

/**
 * The input object of one invocation: `--json` first, then positional arguments and options
 * override its keys. `@path` values read files; local path keys become absolute.
 */
export async function buildInput(
  definition: AnyCommandDefinition,
  positionals: readonly (string | undefined)[],
  options: Readonly<Record<string, unknown>>,
  io: Io,
): Promise<Record<string, unknown>> {
  const input = typeof options.json === "string" ? await readJsonOption(options.json, io) : {};
  const fields = new Map(inputFields(definition).map((field) => [field.key, field]));
  const given: [InputField, unknown][] = [];
  (definition.positional ?? []).forEach((key, index) => {
    const field = fields.get(key);
    const value = positionals[index];
    if (field !== undefined && value !== undefined) given.push([field, value]);
  });
  const positional = new Set(definition.positional);
  for (const field of fields.values()) {
    if (positional.has(field.key) || options[field.key] === undefined) continue;
    given.push([field, options[field.key]]);
  }
  for (const [field, raw] of given) {
    if (field.kind === "boolean" && typeof raw === "boolean") {
      input[field.key] = raw;
    } else if (field.kind === "array") {
      const items = raw as string[];
      input[field.key] = await Promise.all(
        items.map(async (item) =>
          convert(await expandFile(item, io.cwd, field.flag), field.element, field.flag),
        ),
      );
    } else {
      const text = await expandFile(raw as string, io.cwd, field.flag);
      input[field.key] = convert(text, field.kind, field.flag);
    }
  }
  for (const key of LOCAL_PATH_KEYS[definition.name] ?? []) {
    const value = input[key];
    if (typeof value === "string" && value !== "") input[key] = resolve(io.cwd, value);
  }
  return input;
}

export type OutputMode = "json" | "text";

/** The result as the CLI prints it: JSON, the definition's formatter, or the generic text. */
export function renderResult(
  definition: AnyCommandDefinition,
  result: unknown,
  mode: OutputMode,
): string {
  if (mode === "json") return JSON.stringify(result, null, 2);
  if (definition.text !== undefined) {
    const parsed = definition.output.safeParse(result);
    if (parsed.success) return definition.text(parsed.data);
  }
  return formatText(result);
}

export const outputOption = (): Option =>
  new Option(
    "--output <mode>",
    "json or text (default: text on a terminal, json otherwise)",
  ).choices(["json", "text"]);

export function outputMode(options: Readonly<Record<string, unknown>>, io: Io): OutputMode {
  const mode = options.output;
  if (mode === "json" || mode === "text") return mode;
  return io.stdout.isTTY === true ? "text" : "json";
}

/** The parser of a repeatable option: each value is appended, checked against `choices`. */
const collect =
  (choices: readonly string[] | null) =>
  (value: string, previous: string[] | undefined): string[] => {
    if (choices !== null && !choices.includes(value)) {
      throw new InvalidArgumentError(`Allowed choices are ${choices.join(", ")}.`);
    }
    return [...(previous ?? []), value];
  };

/** The option of one input field, with its help text and choices. */
function fieldOption(field: InputField): Option {
  if (field.kind === "boolean") return new Option(field.flag, field.description);
  const hint = (field.kind === "array" ? field.element : field.kind) === "json" ? "json" : "value";
  const array = field.kind === "array";
  const option = new Option(
    `${field.flag} <${hint}>`,
    array ? `${field.description} (repeatable)` : field.description,
  );
  if (field.choices !== null) option.choices(field.choices);
  // After `choices`: a repeatable option collects its values (and still lists its choices).
  if (array) option.argParser(collect(field.choices));
  return option;
}

async function promptGate(input: Record<string, unknown>, io: Io): Promise<void> {
  if (input.project === undefined || (input.scope !== undefined && input.config !== undefined)) {
    return;
  }
  if (!io.stdin.isTTY || !io.stdout.isTTY) {
    throw usageError("Run fctry gate init in a terminal or supply --scope and --config.");
  }
  const common = {
    input: io.stdin as unknown as Readable,
    output: io.stdout as unknown as Writable,
  };
  if (input.scope === undefined) {
    const scope = await prompts.select({
      ...common,
      message: "Where should this project's gate be saved?",
      options: [
        { value: "repo", label: "Repository", hint: ".fctry/gate.json, shared when committed" },
        { value: "user", label: "User", hint: "local project settings, no repository changes" },
      ],
    });
    if (prompts.isCancel(scope)) throw commandError("Gate setup cancelled.");
    input.scope = scope;
  }
  if (input.config === undefined) {
    const id = await prompts.text({ ...common, message: "First check id", placeholder: "lint" });
    if (prompts.isCancel(id)) throw commandError("Gate setup cancelled.");
    const run = await prompts.text({ ...common, message: "Command to run in the task worktree" });
    if (prompts.isCancel(run)) throw commandError("Gate setup cancelled.");
    input.config = { schema: 1, checks: [{ id, run }] };
  }
}

/** `fctry <group> <verb>` for one definition; created on `group` so it inherits its settings. */
function addCommandFor(
  group: Command,
  definition: AnyCommandDefinition,
  verb: string,
  io: Io,
): void {
  const command = group.command(verb).description(definition.description);
  const positional = new Set(definition.positional);
  const fields = inputFields(definition);
  const byKey = new Map(fields.map((field) => [field.key, field]));
  // Optional on the command line: `--json` may supply them; the input schema still requires them.
  for (const key of definition.positional ?? []) {
    command.argument(`[${kebab(key)}]`, byKey.get(key)?.description ?? "");
  }
  for (const field of fields) {
    if (!positional.has(field.key)) command.addOption(fieldOption(field));
  }
  command
    .option("--json <json>", "the input as a JSON object, @file or - for stdin")
    .addOption(outputOption())
    .action(async (...args: unknown[]) => {
      const self = args.at(-1) as Command;
      const options = self.opts<Record<string, unknown>>();
      const input = await buildInput(
        definition,
        self.processedArgs as (string | undefined)[],
        options,
        io,
      );
      if (definition.name === "gate.init") await promptGate(input, io);
      const parsed = definition.input.safeParse(input);
      if (!parsed.success) {
        // A positional argument that is missing or malformed is a usage error (exit 2).
        const usage = parsed.error.issues.flatMap((issue) => {
          const key = issue.path[0];
          if (typeof key !== "string" || !positional.has(key)) return [];
          return input[key] === undefined
            ? [`error: missing required argument '${kebab(key)}'`]
            : [`error: argument '${kebab(key)}': ${issue.message}`];
        });
        if (usage.length > 0) throw usageError(usage.join("\n"));
        throw usageError(formatErrorBody(invalidInput(parsed.error).toBody()));
      }
      const url = await ensureDaemon(io.env);
      // Only a depth a hook was given goes along; anything else in the variable is not one.
      const depth = io.env[EVENT_DEPTH_ENV]?.trim();
      const result = await callRpc(
        url,
        definition.name,
        input,
        cliActor(io),
        depth !== undefined && /^\d+$/.test(depth) ? depth : undefined,
      );
      const text = renderResult(definition, result, outputMode(options, io));
      if (text !== "") writeLine(io.stdout, text);
    });
}

/** Adds `fctry <group> <verb>` for every definition, grouped by the name's prefix. */
export function addRegistryCommands(
  program: Command,
  definitions: Readonly<Record<string, AnyCommandDefinition>>,
  io: Io,
): void {
  const groups = new Map<string, Command>();
  for (const definition of Object.values(definitions)) {
    const dot = definition.name.indexOf(".");
    const group = definition.name.slice(0, dot);
    let parent = groups.get(group);
    if (parent === undefined) {
      const description = (GROUP_DESCRIPTIONS as Readonly<Record<string, string>>)[group];
      if (description === undefined) throw new Error(`Command group ${group} has no description`);
      parent = program.command(group).description(description);
      if (group === "gate") parent.alias("gates");
      groups.set(group, parent);
    }
    addCommandFor(parent, definition, definition.name.slice(dot + 1), io);
  }
}
