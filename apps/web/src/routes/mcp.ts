import { createFileRoute } from "@tanstack/react-router";
import { api } from "../server/engine.ts";

export const Route = createFileRoute("/mcp")({
  server: {
    handlers: {
      GET: ({ request }) => api.mcp(request),
      POST: ({ request }) => api.mcp(request),
      DELETE: ({ request }) => api.mcp(request),
    },
  },
});
