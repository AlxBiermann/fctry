import { createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";
import { createServerEntry } from "@tanstack/react-start/server-entry";

const startHandler = createStartHandler(defaultStreamHandler);

/**
 * The default TanStack Start entry, except that a request whose client went away is answered
 * quietly: Start rethrows the abort of `request.signal` when the client disconnects mid-request,
 * and its error handling would log it as an unhandled error. Every other error goes on to that
 * handling and is logged.
 */
export default createServerEntry({
  async fetch(request, opts) {
    try {
      return await startHandler(request, opts);
    } catch (error) {
      if (request.signal.aborted && error instanceof Error && error.name === "AbortError") {
        // Nobody reads this response: the client already closed the connection.
        return new Response(null, { status: 499 });
      }
      throw error;
    }
  },
});
