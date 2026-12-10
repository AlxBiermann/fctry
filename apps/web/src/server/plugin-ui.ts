import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PLUGIN_MANIFEST_FILE, pluginApprovedShaKey, pluginManifestSchema } from "@fctry/core";
import type { Engine } from "@fctry/engine";
import { z } from "zod";
import { notFound } from "./files.ts";

/**
 * `/api/plugins/<id>/<path>.mjs`: `ui.mjs` or a module it imports. Every segment is a plain name
 * (no dot names, no `node_modules`), so a path never leaves the plugin directory.
 */
const MODULE_PATH =
  /^\/api\/plugins\/([a-z0-9][a-z0-9-]*)\/((?:(?!node_modules\/)[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*(?!node_modules)[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:mjs|js))$/;
const approvalSchema = z.object({ files: z.record(z.string(), z.string()) });

async function readOrNull(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch {
    return null;
  }
}

/**
 * `GET /api/plugins/<id>/<path>.mjs`: `ui.mjs` and the modules it imports, of an enabled,
 * approved plugin whose manifest declares `ui`, served only while the file's bytes are the ones
 * a human approved (a changed file waits for the next approval); 404 otherwise.
 */
export async function handlePluginUi(engine: Engine, request: Request): Promise<Response> {
  const match = MODULE_PATH.exec(new URL(request.url).pathname);
  const id = match?.[1];
  const path = match?.[2];
  if (id === undefined || path === undefined || path.split("/").includes("..")) return notFound();
  const plugin = engine.store.plugins.get(id);
  if (plugin === null || !plugin.enabled || !plugin.approved || plugin.state !== "enabled") {
    return notFound();
  }

  const manifestBytes = await readOrNull(join(plugin.path, PLUGIN_MANIFEST_FILE));
  let declaresUi = false;
  try {
    const manifest = pluginManifestSchema.safeParse(JSON.parse(String(manifestBytes)));
    declaresUi = manifest.success && manifest.data.ui !== undefined;
  } catch {
    declaresUi = false;
  }
  const source = declaresUi ? await readOrNull(join(plugin.path, path)) : null;
  if (source === null) return notFound();

  if (plugin.scope !== "builtin") {
    let approved: Record<string, string> = {};
    try {
      const parsed = approvalSchema.safeParse(
        JSON.parse(engine.store.meta.get(pluginApprovedShaKey(plugin.id)) ?? "null"),
      );
      if (parsed.success) approved = parsed.data.files;
    } catch {
      approved = {};
    }
    const sha = createHash("sha256").update(source).digest("hex");
    if (approved[path] !== sha) return notFound();
  }

  return new Response(new Uint8Array(source), {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
    },
  });
}
