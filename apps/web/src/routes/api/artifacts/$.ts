import { createFileRoute } from "@tanstack/react-router";
import { api } from "../../../server/engine.ts";

export const Route = createFileRoute("/api/artifacts/$")({
  server: {
    handlers: {
      GET: ({ request }) => api.artifacts(request),
      HEAD: ({ request }) => api.artifacts(request),
    },
  },
});
