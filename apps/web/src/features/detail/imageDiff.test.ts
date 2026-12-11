import { afterEach, describe, expect, it, vi } from "vitest";
import { byteSize, comparePixels, imageTypeOf, readStoredImageMode, sidesOf } from "./imageDiff.ts";

/** An opaque grey RGBA image of `width × height`. */
function grey(width: number, height: number): Uint8ClampedArray {
  return new Uint8ClampedArray(width * height * 4).fill(128);
}

/** A copy of `image` with the channel `channel` of pixel (x, y) moved by `by`. */
function changed(
  image: Uint8ClampedArray,
  width: number,
  points: readonly [x: number, y: number][],
  by = 50,
  channel = 0,
): Uint8ClampedArray {
  const copy = image.slice();
  for (const [x, y] of points) {
    const at = (y * width + x) * 4 + channel;
    copy[at] = (copy[at] ?? 0) + by;
  }
  return copy;
}

describe("comparePixels", () => {
  it("finds nothing in identical images", () => {
    const image = grey(8, 8);
    const diff = comparePixels(image, image.slice(), 8, 8, 0);
    expect(diff.changed).toBe(0);
    expect(diff.regions).toEqual([]);
  });

  it("outlines one changed pixel tightly", () => {
    const before = grey(4, 4);
    const diff = comparePixels(before, changed(before, 4, [[2, 1]]), 4, 4, 0);
    expect(diff.changed).toBe(1);
    expect(diff.mask[1 * 4 + 2]).toBe(1);
    expect(diff.regions).toEqual([{ x: 2, y: 1, width: 1, height: 1 }]);
  });

  it("keeps changes far apart in separate regions", () => {
    const before = grey(200, 100);
    const after = changed(before, 200, [
      [3, 4],
      [190, 90],
    ]);
    expect(comparePixels(before, after, 200, 100, 0).regions).toEqual([
      { x: 3, y: 4, width: 1, height: 1 },
      { x: 190, y: 90, width: 1, height: 1 },
    ]);
  });

  it("joins changes in neighbouring cells, diagonals included", () => {
    const before = grey(4, 4);
    const after = changed(before, 4, [
      [0, 0],
      [1, 1],
    ]);
    expect(comparePixels(before, after, 4, 4, 0).regions).toEqual([
      { x: 0, y: 0, width: 2, height: 2 },
    ]);
  });

  it("ignores channel differences up to the tolerance", () => {
    const before = grey(4, 4);
    const after = changed(before, 4, [[0, 0]], 3);
    expect(comparePixels(before, after, 4, 4, 3).changed).toBe(0);
    expect(comparePixels(before, after, 4, 4, 2).changed).toBe(1);
  });

  it("counts a change of transparency alone", () => {
    const before = grey(4, 4);
    const after = changed(before, 4, [[3, 3]], -100, 3);
    expect(comparePixels(before, after, 4, 4, 0).changed).toBe(1);
  });
});

describe("imageTypeOf", () => {
  it.each([
    ["a/B.PNG", "image/png"],
    ["logo.svg", "image/svg+xml"],
    ["a/b.tar.gz", null],
    ["Makefile", null],
  ])("types %s as %s", (path, type) => {
    expect(imageTypeOf(path)).toBe(type);
  });
});

describe("sidesOf", () => {
  it.each([
    ["A", { old: false, new: true }],
    ["?", { old: false, new: true }],
    ["D", { old: true, new: false }],
    ["M", { old: true, new: true }],
  ])("gives %s the sides %o", (status, sides) => {
    expect(sidesOf(status)).toEqual(sides);
  });
});

describe("byteSize", () => {
  it.each([
    [512, "512 B"],
    [999, "999 B"],
    [48_200, "48.2 kB"],
    [999_940, "999.9 kB"],
    [999_960, "1.0 MB"],
    [1_300_000, "1.3 MB"],
  ])("writes %d bytes as %s", (bytes, text) => {
    expect(byteSize(bytes)).toBe(text);
  });
});

describe("readStoredImageMode", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads a stored mode and falls back to side for an unknown one", () => {
    let stored = "flip";
    vi.stubGlobal("localStorage", { getItem: () => stored });
    expect(readStoredImageMode()).toBe("flip");
    stored = "sideways";
    expect(readStoredImageMode()).toBe("side");
  });
});
