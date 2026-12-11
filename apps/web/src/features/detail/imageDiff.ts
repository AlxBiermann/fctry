/** Image content types by lower-cased file extension. */
export const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  svg: "image/svg+xml",
};

/** The image content type of a path by the extension of its base name, lower-cased; null for no image or no extension. */
export function imageTypeOf(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return IMAGE_TYPES[name.slice(dot + 1).toLowerCase()] ?? null;
}

export type ImageMode = "side" | "swipe" | "difference" | "flip" | "onion";

export const IMAGE_MODES: readonly { id: ImageMode; label: string }[] = [
  { id: "side", label: "Side by side" },
  { id: "swipe", label: "Swipe" },
  { id: "difference", label: "Difference" },
  { id: "flip", label: "Flip" },
  { id: "onion", label: "Onion skin" },
];

export const IMAGE_MODE_STORAGE_KEY = "fctry.imageDiff";

/** The comparison chosen last; `side` when nothing valid is stored or storage is unavailable. */
export function readStoredImageMode(): ImageMode {
  try {
    const stored = localStorage.getItem(IMAGE_MODE_STORAGE_KEY);
    return IMAGE_MODES.find((mode) => mode.id === stored)?.id ?? "side";
  } catch {
    return "side";
  }
}

/** Remembers the chosen comparison across reloads. */
export function storeImageMode(mode: ImageMode): void {
  try {
    localStorage.setItem(IMAGE_MODE_STORAGE_KEY, mode);
  } catch {
    // Storage can be unavailable (private mode); the choice then lasts until the page reloads.
  }
}

/** Which sides a status has: no `old` for `A` and `?`, no `new` for `D`. */
export function sidesOf(status: string): { old: boolean; new: boolean } {
  return { old: status !== "A" && status !== "?", new: status !== "D" };
}

/** `512 B`, `48.2 kB`, `1.3 MB` (decimal units, one digit from kB on; never `1000.0 kB`). */
export function byteSize(bytes: number): string {
  if (bytes < 1000) return `${String(bytes)} B`;
  const kilobytes = Math.round(bytes / 100) / 10;
  if (kilobytes < 1000) return `${kilobytes.toFixed(1)} kB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PixelDiff {
  width: number;
  height: number;
  /** How many pixels differ. */
  changed: number;
  /** 1 for every differing pixel, row-major. */
  mask: Uint8Array;
  /** Boxes around the clusters of differing pixels; empty when none differs. */
  regions: Region[];
}

/** Images larger than this are compared scaled down to it. */
export const DIFF_MAX_PIXELS = 4_000_000;
/** More regions than this are outlined as one box around all of them. */
export const MAX_REGIONS = 40;

/**
 * Compares two RGBA buffers of `width × height`. A pixel differs when one of its four channels
 * differs by more than `tolerance`. Differing pixels are binned into cells of about 1/64 of the
 * longer side; touching cells (diagonals included) form one region, tight around its pixels.
 */
export function comparePixels(
  before: Uint8ClampedArray,
  after: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance: number,
): PixelDiff {
  const mask = new Uint8Array(width * height);
  const cell = Math.max(1, Math.ceil(Math.max(width, height) / 64));
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  // Tight pixel bounds per cell; minX -1 marks a cell without a differing pixel.
  const minX = new Int32Array(cols * rows).fill(-1);
  const minY = new Int32Array(cols * rows);
  const maxX = new Int32Array(cols * rows);
  const maxY = new Int32Array(cols * rows);
  let changed = 0;
  for (let y = 0; y < height; y += 1) {
    const row = Math.floor(y / cell) * cols;
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x;
      const at = pixel * 4;
      const delta = Math.max(
        Math.abs((before[at] ?? 0) - (after[at] ?? 0)),
        Math.abs((before[at + 1] ?? 0) - (after[at + 1] ?? 0)),
        Math.abs((before[at + 2] ?? 0) - (after[at + 2] ?? 0)),
        Math.abs((before[at + 3] ?? 0) - (after[at + 3] ?? 0)),
      );
      if (delta <= tolerance) continue;
      mask[pixel] = 1;
      changed += 1;
      const index = row + Math.floor(x / cell);
      if (minX[index] === -1) {
        minX[index] = x;
        minY[index] = y;
        maxX[index] = x;
        maxY[index] = y;
      } else {
        if (x < (minX[index] ?? x)) minX[index] = x;
        if (x > (maxX[index] ?? x)) maxX[index] = x;
        // Rows are visited top to bottom, so y only grows.
        maxY[index] = y;
      }
    }
  }

  const regions: Region[] = [];
  if (changed > 0) {
    const seen = new Uint8Array(cols * rows);
    const stack: number[] = [];
    for (let start = 0; start < cols * rows; start += 1) {
      if (minX[start] === -1 || seen[start] === 1) continue;
      seen[start] = 1;
      stack.push(start);
      let left = Infinity;
      let top = Infinity;
      let right = -Infinity;
      let bottom = -Infinity;
      while (stack.length > 0) {
        const index = stack.pop() ?? 0;
        left = Math.min(left, minX[index] ?? left);
        top = Math.min(top, minY[index] ?? top);
        right = Math.max(right, maxX[index] ?? right);
        bottom = Math.max(bottom, maxY[index] ?? bottom);
        const cx = index % cols;
        const cy = (index - cx) / cols;
        for (let ny = Math.max(0, cy - 1); ny <= Math.min(rows - 1, cy + 1); ny += 1) {
          for (let nx = Math.max(0, cx - 1); nx <= Math.min(cols - 1, cx + 1); nx += 1) {
            const next = ny * cols + nx;
            if (minX[next] === -1 || seen[next] === 1) continue;
            seen[next] = 1;
            stack.push(next);
          }
        }
      }
      regions.push({ x: left, y: top, width: right - left + 1, height: bottom - top + 1 });
    }
  }
  if (regions.length > MAX_REGIONS) {
    const left = Math.min(...regions.map((region) => region.x));
    const top = Math.min(...regions.map((region) => region.y));
    const right = Math.max(...regions.map((region) => region.x + region.width));
    const bottom = Math.max(...regions.map((region) => region.y + region.height));
    return {
      width,
      height,
      changed,
      mask,
      regions: [{ x: left, y: top, width: right - left, height: bottom - top }],
    };
  }
  return { width, height, changed, mask, regions };
}
