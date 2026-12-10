import { createFileRoute } from "@tanstack/react-router";
import { api } from "../../../../server/engine.ts";

/** `ui.mjs` of a plugin and the modules it imports (`/api/plugins/<id>/<path>.mjs`). */
export const Route = createFileRoute("/api/plugins/$id/$")({
  server: { handlers: { GET: ({ request }) => api.pluginUi(request) } },
});
