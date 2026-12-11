import type { Engine } from "@fctry/engine";
import type { McpHttpHandler } from "@modelcontextprotocol/server";
import { handleEvents, KEEP_ALIVE_MS } from "./events.ts";
import { handleDiffBlob, handleHomeFile } from "./files.ts";
import { guarded } from "./guard.ts";
import type { RequestHandler } from "./guard.ts";
import { createMcpEndpoint } from "./mcp.ts";
import { handlePluginUi } from "./plugin-ui.ts";
import { handleRpc } from "./rpc.ts";

/** Every `/api/*` and `/mcp` handler, each behind the Host and Origin checks. */
export interface DaemonApi {
  rpc: RequestHandler;
  events: RequestHandler;
  artifacts: RequestHandler;
  transcripts: RequestHandler;
  pluginUi: RequestHandler;
  diffBlob: RequestHandler;
  health: RequestHandler;
  mcp: RequestHandler;
}

export interface DaemonApiOptions {
  engine: () => Promise<Engine>;
  port: () => number;
  keepAliveMs?: number;
}

export function createApi(opts: DaemonApiOptions): DaemonApi {
  let mcp: Promise<McpHttpHandler> | null = null;
  const withEngine = (fn: (engine: Engine, request: Request) => Response | Promise<Response>) =>
    guarded(opts.port, async (request) => fn(await opts.engine(), request));
  return {
    rpc: withEngine(handleRpc),
    events: withEngine((engine, request) =>
      handleEvents(engine, request, opts.keepAliveMs ?? KEEP_ALIVE_MS),
    ),
    artifacts: withEngine((engine, request) => handleHomeFile(engine, "artifacts", request)),
    transcripts: withEngine((engine, request) => handleHomeFile(engine, "transcripts", request)),
    pluginUi: withEngine(handlePluginUi),
    diffBlob: withEngine(handleDiffBlob),
    health: withEngine((engine) =>
      Response.json({ ok: true, version: engine.version, pid: process.pid, home: engine.home }),
    ),
    mcp: withEngine(async (engine, request) => {
      mcp ??= createMcpEndpoint(engine).catch((error: unknown) => {
        mcp = null;
        throw error;
      });
      return (await mcp).fetch(request);
    }),
  };
}
