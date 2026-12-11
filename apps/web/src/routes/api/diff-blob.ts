import { createFileRoute } from "@tanstack/react-router";
import { api } from "../../server/engine.ts";

export const Route = createFileRoute("/api/diff-blob")({
  server: { handlers: { GET: ({ request }) => api.diffBlob(request) } },
});
