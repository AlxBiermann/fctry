import type { z } from "zod";

/**
 * A command of the registry. Every surface (HTTP `/api/rpc/<name>`, MCP tool `<group>_<verb>`,
 * CLI `fctry <group> <verb>`) parses `input` with the same schema.
 */
export interface CommandDefinition<
  N extends string = string,
  I extends z.ZodType = z.ZodType,
  O extends z.ZodType = z.ZodType,
> {
  name: N;
  description: string;
  input: I;
  output: O;
  /** Exposed as an MCP tool. */
  mcp: boolean;
  /** Only `ui` and `cli` may call it; any other actor gets `forbidden_actor`. */
  human?: true;
  /** Input keys the CLI takes as positional arguments, in order. */
  positional?: readonly string[];
  /**
   * How the CLI prints the result in text mode; without it the CLI prints a table for an array
   * of objects and key and value lines otherwise. Pure.
   */
  text?(output: z.output<O>): string;
}

export type AnyCommandDefinition = CommandDefinition;

export function defineCommand<const N extends string, I extends z.ZodType, O extends z.ZodType>(
  definition: CommandDefinition<N, I, O>,
): CommandDefinition<N, I, O> {
  return definition;
}

/** The definitions of one group, keyed by name. */
export type CommandGroup<D extends readonly AnyCommandDefinition[]> = {
  [K in D[number] as K["name"]]: K;
};

export function commandGroup<const D extends readonly AnyCommandDefinition[]>(
  ...definitions: D
): CommandGroup<D> {
  return Object.fromEntries(
    definitions.map((definition) => [definition.name, definition]),
  ) as CommandGroup<D>;
}
