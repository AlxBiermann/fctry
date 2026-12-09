import { createFileRoute } from "@tanstack/react-router";
import { api } from "../../server/engine.ts";

export const Route = createFileRoute("/api/health")({
  server: { handlers: { GET: ({ request }) => api.health(request) } },
});
