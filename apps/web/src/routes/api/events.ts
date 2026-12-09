import { createFileRoute } from "@tanstack/react-router";
import { api } from "../../server/engine.ts";

export const Route = createFileRoute("/api/events")({
  server: { handlers: { GET: ({ request }) => api.events(request) } },
});
