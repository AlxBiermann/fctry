import type { ActionRun, HerdrActionResult } from "../../../../../plugins/herdr/plugin.ts";
import type { Engine } from "../../types.ts";
import { readConfig } from "../tasks/config.ts";
import { requireHerdr, rethrow } from "./provider.ts";

/** The UI line for a failed action whose terminal stays open. */
export const ACTION_FAILED_OPEN = "The command failed. Its terminal is still open in herdr.";

/**
 * Runs a plugin action `via: "herdr"` in a terminal of the configured client, for at most 120 s.
 * `command` is the rendered, shell-quoted `run` of the action.
 */
export async function runHerdrAction(engine: Engine, opts: ActionRun): Promise<HerdrActionResult> {
  const { client } = (await readConfig(engine.home)).herdr;
  return requireHerdr(engine).client(client).runAction(opts).catch(rethrow);
}
