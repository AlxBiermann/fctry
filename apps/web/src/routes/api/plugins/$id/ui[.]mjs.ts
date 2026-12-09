import { createFileRoute } from "@tanstack/react-router";
import { api } from "../../../../server/engine.ts";

export const Route = createFileRoute("/api/plugins/$id/ui.mjs")({
  server: { handlers: { GET: ({ request }) => api.pluginUi(request) } },
});
