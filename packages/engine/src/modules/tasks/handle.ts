import type { Actor, CommandName, CommandOutput, CommandParsedInput } from "@fctry/core";
import type { Engine, Handler } from "../../types.ts";

export interface HandlerContext {
  actor: Actor;
  engine: Engine;
}

/**
 * A handler typed by its command: `invoke` has already parsed the input with the command's
 * schema, so the handler receives the schema's output type.
 */
export function handle<N extends CommandName>(
  name: N,
  fn: (
    input: CommandParsedInput<N>,
    ctx: HandlerContext,
  ) => CommandOutput<N> | Promise<CommandOutput<N>>,
): [N, Handler] {
  // `invoke` parsed `input` with `definitions[name].input` before calling the handler.
  const typed = fn as (input: unknown, ctx: HandlerContext) => unknown;
  return [name, typed];
}
