import { EVENT_DEPTH_HEADER, formatErrorBody, rpcResponseSchema } from "@fctry/core";
import { humanDecisionNote } from "./actor.ts";
import type { CliActor } from "./actor.ts";
import { CliError, EXIT } from "./io.ts";

/**
 * `POST <url>/api/rpc/<name>` as `caller.actor` (`cli` only for a person, see `cliActor`). A
 * command error throws exit 1 (exit 2 for `invalid_input`) with `<code>: <message>` and its
 * reasons, and for an agent refused a human's decision, how a person takes it; an unreachable
 * daemon throws exit 3. `eventDepth`, a hook's `FCTRY_EVENT_DEPTH`, goes along as
 * `x-fctry-event-depth`, so what the call causes stays in the hook's chain of plugin events.
 */
export async function callRpc(
  url: string,
  name: string,
  input: unknown,
  caller: CliActor,
  eventDepth?: string,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${url}/api/rpc/${name}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-fctry-actor": caller.actor,
        ...(eventDepth === undefined ? {} : { [EVENT_DEPTH_HEADER]: eventDepth }),
      },
      body: JSON.stringify(input),
    });
  } catch {
    throw new CliError(EXIT.unreachable, `The fctry daemon is not reachable at ${url}.`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  const parsed = rpcResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new CliError(
      EXIT.command,
      `internal: the daemon answered ${name} with an unexpected HTTP ${String(response.status)} response`,
    );
  }
  if (!parsed.data.ok) {
    const { error } = parsed.data;
    // Input the daemon refuses is a usage error, like input the CLI refuses itself.
    const code = error.code === "invalid_input" ? EXIT.usage : EXIT.command;
    const note = caller.why === null ? null : humanDecisionNote(name, error, caller.why);
    const text = formatErrorBody(error);
    throw new CliError(code, note === null ? text : `${text}\n${note}`);
  }
  return parsed.data.result;
}
