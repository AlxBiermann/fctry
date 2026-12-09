import { createFileRoute } from "@tanstack/react-router";
import { api } from "../../../server/engine.ts";

export const Route = createFileRoute("/api/rpc/$")({
  server: { handlers: { POST: ({ request }) => api.rpc(request) } },
});
