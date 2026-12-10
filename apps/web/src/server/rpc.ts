import { ERROR_HTTP_STATUS, FctryError, isFctryError } from "@fctry/core";
import type { Actor, ErrorBody, RpcResponse } from "@fctry/core";
import type { Engine } from "@fctry/engine";

export const ACTOR_HEADER = "x-fctry-actor";
const RPC_PREFIX = "/api/rpc/";

/**
 * The actor of an HTTP caller: `ui`, `cli` and `agent` as sent; a missing header is `agent`, so
 * a caller that does not say who it is never counts as a human (least privilege). The web UI
 * sends `ui`; the CLI sends `cli` only when a person runs it, else `agent`; `fctry mcp` (stdio)
 * relays an agent's calls as `agent`; MCP over `/mcp` is always `agent`. Any other value
 * (`system`, `plugin:<id>`, a typo) is refused, since only the daemon itself acts as those.
 */
export function actorFrom(request: Request): Actor {
  const header = request.headers.get(ACTOR_HEADER);
  if (header === null) return "agent";
  const value = header.trim();
  if (value === "ui" || value === "cli" || value === "agent") return value;
  throw new FctryError("invalid_input", `${ACTOR_HEADER}: must be ui, cli or agent`);
}

function json(body: RpcResponse, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function errorResponse(error: unknown): Response {
  const body: ErrorBody = isFctryError(error)
    ? error.toBody()
    : { code: "internal", message: error instanceof Error ? error.message : String(error) };
  return json({ ok: false, error: body }, ERROR_HTTP_STATUS[body.code]);
}

async function readInput(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new FctryError("invalid_input", "The request body is not valid JSON.");
  }
}

/** `POST /api/rpc/<name>`: runs the command with the JSON body as input. */
export async function handleRpc(engine: Engine, request: Request): Promise<Response> {
  try {
    const { pathname } = new URL(request.url);
    let name = "";
    try {
      if (pathname.startsWith(RPC_PREFIX))
        name = decodeURIComponent(pathname.slice(RPC_PREFIX.length));
    } catch {
      name = "";
    }
    if (name === "") throw new FctryError("not_found", "Name a command: POST /api/rpc/<name>.");
    const actor = actorFrom(request);
    const input = await readInput(request);
    const result = await engine.invoke(name, input, actor);
    return json({ ok: true, result: result ?? null }, 200);
  } catch (error) {
    return errorResponse(error);
  }
}
