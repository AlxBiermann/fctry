import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PLUGIN_MANIFEST_FILE, pluginApprovedShaKey, pluginManifestSchema } from "@fctry/core";
import type { Engine } from "@fctry/engine";
import { z } from "zod";
import { notFound } from "./files.ts";

const UI_FILE = "ui.mjs";
const UI_PATH = /^\/api\/plugins\/([a-z0-9][a-z0-9-]*)\/ui\.mjs$/;
const approvedShaSchema = z.record(z.string(), z.string());

async function readOrNull(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch {
    return null;
  }
}

/**
 * `GET /api/plugins/<id>/ui.mjs`: the UI module of an enabled, approved plugin whose manifest
 * declares `ui`, served only while its bytes are the ones a human approved (a changed file waits
 * for the next approval); 404 otherwise.
 */
export async function handlePluginUi(engine: Engine, request: Request): Promise<Response> {
  const match = UI_PATH.exec(new URL(request.url).pathname);
  const id = match?.[1];
  if (id === undefined) return notFound();
  const plugin = engine.store.plugins.get(id);
  if (plugin === null || !plugin.enabled || !plugin.approved || plugin.state !== "enabled") {
    return notFound();
  }

  const manifestBytes = await readOrNull(join(plugin.path, PLUGIN_MANIFEST_FILE));
  let declaresUi = false;
  try {
    const manifest = pluginManifestSchema.safeParse(JSON.parse(String(manifestBytes)));
    declaresUi = manifest.success && manifest.data.ui === UI_FILE;
  } catch {
    declaresUi = false;
  }
  const source = declaresUi ? await readOrNull(join(plugin.path, UI_FILE)) : null;
  if (source === null) return notFound();

  if (plugin.scope !== "builtin") {
    const stored = engine.store.meta.get(pluginApprovedShaKey(plugin.id));
    let approved: Record<string, string> = {};
    try {
      const parsed = approvedShaSchema.safeParse(JSON.parse(stored ?? "null"));
      if (parsed.success) approved = parsed.data;
    } catch {
      approved = {};
    }
    const sha = createHash("sha256").update(source).digest("hex");
    if (approved[UI_FILE] !== sha) return notFound();
  }

  return new Response(new Uint8Array(source), {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
    },
  });
}
