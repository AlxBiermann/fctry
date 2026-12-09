/** The daemon's port when neither `NITRO_PORT` nor `PORT` is set. */
export const DEFAULT_PORT = 4780;

/** The port the daemon serves on, read the way Nitro's Node server reads it. */
export function daemonPort(env: NodeJS.ProcessEnv = process.env): number {
  const port = Number.parseInt(env.NITRO_PORT ?? env.PORT ?? "", 10);
  return Number.isInteger(port) && port > 0 ? port : DEFAULT_PORT;
}

/** `127.0.0.1:<port>` and `localhost:<port>`: the only hosts `/api/*` and `/mcp` answer for. */
export function allowedHosts(port: number): string[] {
  return [`127.0.0.1:${String(port)}`, `localhost:${String(port)}`];
}

function forbidden(message: string): Response {
  return new Response(`${message}\n`, {
    status: 403,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

/**
 * The 403 for a request whose `Host` is not the daemon's own address, or whose `Origin` names
 * another site (a web page trying to drive the local daemon); null when the request may pass.
 */
export function rejectForeign(request: Request, port: number): Response | null {
  const hosts = allowedHosts(port);
  const host = request.headers.get("host");
  if (host === null || !hosts.includes(host.toLowerCase())) {
    return forbidden(`Forbidden: fctry answers only for ${hosts.join(" and ")}.`);
  }
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const url = URL.canParse(origin) ? new URL(origin) : null;
    if (url?.protocol !== "http:" || !hosts.includes(url.host)) {
      return forbidden(`Forbidden: requests from ${origin} are not accepted.`);
    }
  }
  return null;
}

export type RequestHandler = (request: Request) => Promise<Response>;

/** `handler` behind the Host and Origin checks. */
export function guarded(port: () => number, handler: RequestHandler): RequestHandler {
  return async (request) => rejectForeign(request, port()) ?? handler(request);
}
