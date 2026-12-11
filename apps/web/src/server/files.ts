import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { isFctryError } from "@fctry/core";
import { diffBlob } from "@fctry/engine";
import type { Engine } from "@fctry/engine";

/** The home directories served over HTTP, each below `/api/<root>/`. */
export type FileRoot = "artifacts" | "transcripts";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".txt": "text/plain; charset=utf-8",
};

/** The plain 404 every file route answers with, whatever made the file unreachable. */
export const notFound = (): Response =>
  new Response("Not found\n", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });

/**
 * The file below `<home>/<root>` the request names, or null when it does not exist, is not a
 * regular file, or resolves (through `..`, an encoded separator or a symlink) outside the root.
 */
async function locate(
  engine: Engine,
  root: FileRoot,
  request: Request,
): Promise<{ path: string; size: number } | null> {
  const prefix = `/api/${root}/`;
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith(prefix)) return null;
  let relative: string;
  try {
    relative = pathname.slice(prefix.length).split("/").map(decodeURIComponent).join("/");
  } catch {
    return null;
  }
  if (relative === "" || relative.includes("\0")) return null;
  const base = resolve(engine.home, root);
  if (!resolve(base, relative).startsWith(base + sep)) return null;
  try {
    const realBase = await realpath(base);
    const real = await realpath(join(base, relative));
    if (!real.startsWith(realBase + sep)) return null;
    const info = await stat(real);
    return info.isFile() ? { path: real, size: info.size } : null;
  } catch {
    return null;
  }
}

/**
 * The inclusive byte range of a single-range `Range: bytes=` header; `"unsatisfiable"` for a
 * range outside the file, null for no or an unsupported (multi-range, other unit) header.
 */
function byteRange(
  header: string | null,
  size: number,
): { start: number; end: number } | "unsatisfiable" | null {
  const match = header === null ? null : /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return null;
  const [, from = "", to = ""] = match;
  if (from === "" && to === "") return null;
  if (from === "") {
    const suffix = Number(to);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(from);
  const end = to === "" ? size - 1 : Math.min(Number(to), size - 1);
  if (start >= size || end < start) return "unsatisfiable";
  return { start, end };
}

/**
 * `GET|HEAD /api/artifacts/<taskId>/<file>` and `/api/transcripts/<taskId>/<file>`: the file from
 * the home directory, with single-range `Range` support so videos can seek.
 */
export async function handleHomeFile(
  engine: Engine,
  root: FileRoot,
  request: Request,
): Promise<Response> {
  const file = await locate(engine, root, request);
  if (file === null) return notFound();
  const headers = new Headers({
    "content-type": CONTENT_TYPES[extname(file.path).toLowerCase()] ?? "application/octet-stream",
    "accept-ranges": "bytes",
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
  });
  const range = byteRange(request.headers.get("range"), file.size);
  if (range === "unsatisfiable") {
    headers.set("content-range", `bytes */${String(file.size)}`);
    return new Response(null, { status: 416, headers });
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? file.size - 1;
  headers.set("content-length", String(Math.max(0, end - start + 1)));
  if (range !== null) {
    headers.set("content-range", `bytes ${String(start)}-${String(end)}/${String(file.size)}`);
  }
  const status = range === null ? 200 : 206;
  if (request.method === "HEAD" || file.size === 0) return new Response(null, { status, headers });
  const stream = Readable.toWeb(createReadStream(file.path, { start, end }));
  return new Response(stream as ReadableStream<Uint8Array>, { status, headers });
}

/**
 * `GET /api/diff-blob?id=<task>&path=<path>&side=old|new`: one side of a changed file. Always
 * `application/octet-stream` as an attachment, so an SVG opened at this URL never runs as a
 * document on the daemon's origin; the page types the blob itself.
 */
export async function handleDiffBlob(engine: Engine, request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const id = params.get("id");
  const path = params.get("path");
  const side = params.get("side");
  if (!id || !path || (side !== "old" && side !== "new")) return notFound();
  let bytes: Buffer<ArrayBuffer>;
  try {
    bytes = await diffBlob(engine, id, path, side);
  } catch (error) {
    if (isFctryError(error)) return notFound();
    throw error;
  }
  return new Response(bytes, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(bytes.length),
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
      "content-disposition": "attachment",
    },
  });
}
