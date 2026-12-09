import type { FactoryEvent } from "@fctry/core";
import type { Engine } from "@fctry/engine";

/** The interval of the keep-alive comment line. */
export const KEEP_ALIVE_MS = 20_000;
const REPLAY_PAGE = 500;

/**
 * The id after which to deliver: the `Last-Event-ID` an `EventSource` sends when it reconnects
 * (it resumes after the last event received, whatever `since` the URL still carries), else
 * `since`, else the latest event (only events appended after connecting). Null when invalid.
 */
function startAfter(engine: Engine, request: Request): number | null {
  const raw =
    request.headers.get("last-event-id") ?? new URL(request.url).searchParams.get("since");
  if (raw === null || raw.trim() === "") return engine.store.events.latestId();
  return /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : null;
}

/**
 * `GET /api/events?since=<id>`: a `text/event-stream` with an `id:` and one `data:` line of JSON
 * per event row (replayed from the store, then live), and a comment line every 20 s.
 */
export function handleEvents(
  engine: Engine,
  request: Request,
  keepAliveMs: number = KEEP_ALIVE_MS,
): Response {
  const since = startAfter(engine, request);
  if (since === null) {
    return new Response("since: must be a non-negative integer event id\n", {
      status: 400,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

  const encoder = new TextEncoder();
  let stop = (): void => undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let last = since;
      let closed = false;
      const write = (text: string): void => {
        if (!closed) controller.enqueue(encoder.encode(text));
      };
      const send = (event: FactoryEvent): void => {
        // Ids grow monotonically; the dedupe covers an event both replayed and delivered live.
        if (event.id <= last) return;
        last = event.id;
        write(`id: ${String(event.id)}\ndata: ${JSON.stringify(event)}\n\n`);
      };

      // Subscribe before replaying: delivery and the replay both run synchronously, so no event
      // committed in between is missed.
      const unsubscribe = engine.subscribe(send);
      const timer = setInterval(() => {
        write(": keep-alive\n\n");
      }, keepAliveMs);
      stop = () => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        unsubscribe();
        request.signal.removeEventListener("abort", stop);
        try {
          controller.close();
        } catch {
          // The consumer already cancelled the stream.
        }
      };
      request.signal.addEventListener("abort", stop);

      write(": connected\n\n");
      for (;;) {
        const page = engine.store.events.since(last, REPLAY_PAGE);
        for (const event of page) send(event);
        if (page.length < REPLAY_PAGE) break;
      }
    },
    cancel() {
      stop();
    },
  });

  return new Response(body, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    },
  });
}
