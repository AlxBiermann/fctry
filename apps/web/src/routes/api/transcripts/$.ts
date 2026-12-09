import { createFileRoute } from "@tanstack/react-router";
import { api } from "../../../server/engine.ts";

export const Route = createFileRoute("/api/transcripts/$")({
  server: {
    handlers: {
      GET: ({ request }) => api.transcripts(request),
      HEAD: ({ request }) => api.transcripts(request),
    },
  },
});
