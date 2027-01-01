import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

/** Only the thread adapter receives an authenticated client. */
export interface T3Client {
  call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  close(): Promise<void>;
}

/** One streamable HTTP session per role. No automatic reauthorization, step-up or write retries.
 * An expired transport is replaced on the next call, never in the middle of a launch. */
export function createT3Client(
  endpoint: string,
  version: string,
  plugin: AbortSignal,
  getToken: () => string,
  rejected: (token: string) => void,
): T3Client {
  const lifetime = new AbortController();
  const activeSignal = AbortSignal.any([lifetime.signal, plugin]);
  function session(token: string) {
    let invalid = false;
    const client = new Client({ name: "fctry", version });
    const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
      authProvider: { token: () => Promise.resolve(token) },
      onInsufficientScope: "throw",
      requestInit: { headers: { "T3-Mode-Limit": "approval-required/default" } },
      async fetch(url, init) {
        if (new URL(url).href !== endpoint) throw new Error("Unexpected T3 Code URL.");
        const signals = init?.signal ? [init.signal] : [];
        if (init?.method === "DELETE") signals.push(AbortSignal.timeout(1500));
        else signals.push(activeSignal);
        const response = await fetch(url, {
          ...init,
          signal: AbortSignal.any(signals),
          redirect: "error",
        });
        if (init?.method === "POST") {
          if (response.status === 401 || response.status === 403) {
            invalid = true;
            rejected(token);
          } else if (response.status === 404) invalid = true;
        }
        return response;
      },
    });
    let ready = false;
    const connected = client
      .connect(transport, { timeout: 10_000, signal: activeSignal })
      .then(() => {
        ready = true;
      });
    return {
      token,
      invalid: () => invalid,
      connected,
      client,
      async close() {
        if (ready && !invalid && transport.sessionId)
          await transport.terminateSession().catch(() => undefined);
        await client.close().catch(() => undefined);
      },
    };
  }
  let current: ReturnType<typeof session> | undefined;
  return {
    async call(name, args, signal) {
      activeSignal.throwIfAborted();
      signal?.throwIfAborted();
      const token = getToken();
      if (current && (current.token !== token || current.invalid())) {
        const previous = current;
        current = undefined;
        void previous.close();
      }
      const active = (current ??= session(token));
      try {
        await active.connected;
      } catch {
        if (current === active) current = undefined;
        await active.close();
        throw new Error(
          "Cannot connect to T3 Code. Check the local server and sign-in in Settings → Agents.",
        );
      }
      signal?.throwIfAborted();
      const result = await active.client
        .callTool(
          { name, arguments: args },
          {
            timeout: 55_000,
            signal: signal ? AbortSignal.any([signal, activeSignal]) : activeSignal,
          },
        )
        .catch(() => {
          signal?.throwIfAborted();
          throw new Error("T3 Code did not confirm the request. Check the thread and connection.");
        });
      // Tool errors can echo prompts, authorization headers and server paths. Keep them out of
      // daemon logs and the browser. The adapter validates the public result before storing it.
      if (result.isError)
        throw new Error(`T3 Code declined ${name}. Check the thread and access level.`);
      if (result.structuredContent !== undefined) return result.structuredContent;
      const item = result.content[0];
      if (item?.type === "text") {
        try {
          return JSON.parse(item.text) as unknown;
        } catch {
          /* No unstructured result is safe to use as thread state. */
        }
      }
      throw new Error(`T3 Code returned no data for ${name}.`);
    },
    async close() {
      lifetime.abort();
      await current?.close();
      current = undefined;
    },
  };
}
