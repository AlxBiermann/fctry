import type { Engine } from "../../types.ts";
import { clientFor } from "./client.ts";
import type { ActionRun, HerdrActionResult } from "./client.ts";
import { requireEnabled } from "./connector.ts";

/** The UI line for a failed action whose terminal stays open. */
export const ACTION_FAILED_OPEN = "The command failed. Its terminal is still open in herdr.";

/**
 * Runs a plugin action `via: "herdr"` in a terminal of the configured client, for at most 120 s.
 * `command` is the rendered, shell-quoted `run` of the action.
 */
export async function runHerdrAction(engine: Engine, opts: ActionRun): Promise<HerdrActionResult> {
  return clientFor(await requireEnabled(engine.home)).runAction(opts);
}
