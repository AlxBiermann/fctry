import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { formatErrorBody, invalidInput } from "@fctry/core";
import type { AnyCommandDefinition } from "@fctry/core";
import { Command, Option } from "commander";
import { z } from "zod";
import { ensureDaemon } from "./daemon.ts";
import { formatText } from "./format.ts";
import { CliError, EXIT, readAll, usageError, writeLine } from "./io.ts";
import type { Io } from "./io.ts";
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
}

/**
 * Input keys that name a file or directory on the caller's machine; a relative value is
 * resolved against the caller's working directory before it reaches the daemon.
 */
const LOCAL_PATH_KEYS: Readonly<Record<string, readonly string[]>> = {
  "project.add": ["path"],
  "plugin.add": ["path"],
  "plugin.validate": ["path"],
  "proof.attach": ["path"],
  "task.start": ["cwd"],
  "task.pause": ["cwd"],
};

export const kebab = (key: string): string => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function peel(schema: z.ZodType): { schema: z.ZodType; optional: boolean } {
  let current = schema;
  let optional = false;
  for (;;) {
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
      return { schema: current, optional };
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

/** The top-level keys of a command's input with how each is given on the command line. */
export function inputFields(definition: AnyCommandDefinition): InputField[] {
  const input = peel(definition.input).schema;
  if (!(input instanceof z.ZodObject)) return [];
  return Object.entries(input.shape as Record<string, z.ZodType>).map(([key, field]) => {
    const { schema, optional } = peel(field);
    const array = schema instanceof z.ZodArray;
    return {
      key,
      flag: `--${kebab(key)}`,
      kind: array ? "array" : valueKind(schema),
      element: array ? valueKind(schema.element as z.ZodType) : "json",
      optional,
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

const collect = (value: string, previous: string[] | undefined): string[] => [
  ...(previous ?? []),
  value,
];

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
  // Optional on the command line: `--json` may supply them; the input schema still requires them.
  for (const key of definition.positional ?? []) command.argument(`[${kebab(key)}]`);
  for (const field of fields) {
    if (positional.has(field.key)) continue;
    if (field.kind === "boolean") {
      command.option(field.flag);
    } else if (field.kind === "array") {
      const hint = field.element === "json" ? "json" : "value";
      command.option(`${field.flag} <${hint}>`, "repeatable", collect);
    } else {
      command.option(`${field.flag} <${field.kind === "json" ? "json" : "value"}>`);
    }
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
        throw new CliError(EXIT.command, formatErrorBody(invalidInput(parsed.error).toBody()));
      }
      const url = await ensureDaemon(io.env);
      const result = await callRpc(url, definition.name, input);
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
      parent = program.command(group).description(`${group} commands`);
      groups.set(group, parent);
    }
    addCommandFor(parent, definition, definition.name.slice(dot + 1), io);
  }
}
