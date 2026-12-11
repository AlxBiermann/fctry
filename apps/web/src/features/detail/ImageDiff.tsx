import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type PointerEvent,
  type ReactNode,
} from "react";
import { Segments, Select, TextButton, cx } from "../../components/index.ts";
import { useTheme } from "../../shell/index.ts";
import {
  DIFF_MAX_PIXELS,
  IMAGE_MODES,
  byteSize,
  comparePixels,
  sidesOf,
  type ImageMode,
  type PixelDiff,
} from "./imageDiff.ts";
import styles from "./ImageDiff.module.css";
import type { FileAccess } from "./types.ts";

export interface ImageDiffProps {
  taskId: string;
  path: string;
  /** git's status letter; decides which sides exist. */
  status: string;
  /** The change key the file list was read at; an image read at a key never goes stale. */
  version: string | null;
  access: FileAccess;
  mode: ImageMode;
  onModeChange: (mode: ImageMode) => void;
}

/** The height of an image section before it has loaded. */
export const IMAGE_ESTIMATE = "24rem";

type Zoom = "fit" | "1" | "2" | "4";
const ZOOMS: readonly { id: Zoom; label: string }[] = [
  { id: "fit", label: "Fit" },
  { id: "1", label: "100%" },
  { id: "2", label: "200%" },
  { id: "4", label: "400%" },
];

interface Decoded {
  url: string;
  image: HTMLImageElement;
  width: number;
  height: number;
  /** Bytes of the blob the image was decoded from. */
  size: number;
}

/**
 * The decoded image of a blob, `"error"` when it cannot be decoded, undefined without a blob or
 * before the first one has decoded. A new blob keeps the last image until it has decoded itself,
 * so a changed worktree never flashes a loading block. An SVG gets a `data:` URL: opened in a tab
 * of its own it runs on an opaque origin, where a `blob:` URL would run it on the daemon's.
 */
function useDecodedImage(blob: Blob | undefined): Decoded | "error" | undefined {
  const [result, setResult] = useState<Decoded | "error" | undefined>(undefined);
  useEffect(() => {
    if (blob === undefined) return;
    let live = true;
    // The URL until an image shown with it takes it over; the effect below revokes it from then.
    let pending: string | null = null;
    const image = new Image();
    image.onload = () => {
      if (!live || pending === null) return;
      // An SVG without a size of its own gets the browser's default replaced-element size.
      const width = image.naturalWidth || 300;
      const height = image.naturalHeight || 150;
      setResult({ url: pending, image, width, height, size: blob.size });
      pending = null;
    };
    image.onerror = () => {
      if (live) setResult("error");
    };
    if (blob.type === "image/svg+xml") {
      const reader = new FileReader();
      reader.onload = () => {
        if (!live || typeof reader.result !== "string") return;
        pending = reader.result;
        image.src = pending;
      };
      reader.onerror = () => {
        if (live) setResult("error");
      };
      reader.readAsDataURL(blob);
    } else {
      pending = URL.createObjectURL(blob);
      image.src = pending;
    }
    return () => {
      live = false;
      if (pending?.startsWith("blob:")) URL.revokeObjectURL(pending);
    };
  }, [blob]);
  // A shown object URL is revoked once the next image replaced it, or the section unmounts.
  useEffect(() => {
    if (typeof result !== "object" || !result.url.startsWith("blob:")) return;
    const { url } = result;
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [result]);
  return blob === undefined ? undefined : result;
}

/** Both images as RGBA at one size, scaled down to at most `DIFF_MAX_PIXELS`; null without a 2d canvas. */
function readPixels(
  before: Decoded,
  after: Decoded,
): { before: Uint8ClampedArray; after: Uint8ClampedArray; width: number; height: number } | null {
  const fullWidth = Math.max(before.width, after.width);
  const fullHeight = Math.max(before.height, after.height);
  const scale = Math.min(1, Math.sqrt(DIFF_MAX_PIXELS / (fullWidth * fullHeight)));
  const width = Math.max(1, Math.round(fullWidth * scale));
  const height = Math.max(1, Math.round(fullHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (context === null) return null;
  try {
    context.drawImage(before.image, 0, 0, before.width * scale, before.height * scale);
    const beforePixels = context.getImageData(0, 0, width, height).data;
    context.clearRect(0, 0, width, height);
    context.drawImage(after.image, 0, 0, after.width * scale, after.height * scale);
    return {
      before: beforePixels,
      after: context.getImageData(0, 0, width, height).data,
      width,
      height,
    };
  } catch {
    // A canvas the browser considers tainted (an SVG with foreign content) cannot be read.
    return null;
  }
}

interface FrameProps extends HTMLAttributes<HTMLDivElement> {
  width: number;
  height: number;
  zoom: Zoom;
}

/** The `width × height` ground both images sit in, top-left, on a checkerboard. */
function Frame({ width, height, zoom, className, style, ...rest }: FrameProps) {
  return (
    <div
      {...rest}
      className={cx(styles.frame, className)}
      data-pixelated={zoom === "2" || zoom === "4" ? "" : undefined}
      style={{
        width:
          zoom === "fit" ? `min(100%, ${String(width)}px)` : `${String(width * Number(zoom))}px`,
        aspectRatio: `${String(width)} / ${String(height)}`,
        ...style,
      }}
    />
  );
}

/** Boxes around the changed regions, in percent of the compared size. */
function Outlines({ diff }: { diff: PixelDiff }) {
  return (
    <div className={styles.layer} aria-hidden="true">
      {diff.regions.map((region) => (
        <span
          key={`${String(region.x)},${String(region.y)}`}
          className={styles.box}
          style={{
            left: `${String((region.x / diff.width) * 100)}%`,
            top: `${String((region.y / diff.height) * 100)}%`,
            width: `${String((region.width / diff.width) * 100)}%`,
            height: `${String((region.height / diff.height) * 100)}%`,
          }}
        />
      ))}
    </div>
  );
}

/** The changed pixels in the canvas's CSS colour, stretched over the frame. */
function DifferenceCanvas({ diff }: { diff: PixelDiff | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  // The colour is read when painting, so a theme change paints again.
  const theme = useTheme();
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (element == null || context == null || diff === null) return;
    const data = new ImageData(diff.width, diff.height);
    for (let pixel = 0; pixel < diff.mask.length; pixel += 1) {
      if (diff.mask[pixel] === 1) data.data[pixel * 4 + 3] = 255;
    }
    context.putImageData(data, 0, 0);
    context.globalCompositeOperation = "source-in";
    context.fillStyle = getComputedStyle(element).color;
    context.fillRect(0, 0, diff.width, diff.height);
    context.globalCompositeOperation = "source-over";
  }, [diff, theme]);
  return (
    <canvas
      ref={canvas}
      className={cx(styles.layer, styles.difference)}
      width={diff?.width ?? 1}
      height={diff?.height ?? 1}
      aria-hidden="true"
    />
  );
}

/** `3.10 % of pixels differ in 2 areas.` or `The pixels are identical.` */
function diffSentence(diff: PixelDiff): string {
  if (diff.changed === 0) return "The pixels are identical.";
  const share = (diff.changed / (diff.width * diff.height)) * 100;
  const areas = diff.regions.length;
  return `${share < 0.01 ? "less than 0.01" : share.toFixed(2)} % of pixels differ in ${String(areas)} ${areas === 1 ? "area" : "areas"}.`;
}

/**
 * Before (merge base) and after (working tree) of a changed image, compared side by side, by
 * swiping, as a difference mask, by flipping, or as an onion skin, with the changed regions
 * outlined. A side the status does not have is not asked for; the other is shown alone.
 */
export function ImageDiff({
  taskId,
  path,
  status,
  version,
  access,
  mode,
  onModeChange,
}: ImageDiffProps) {
  const sides = sidesOf(status);
  // One `useQuery` per side: `useQueries` makes a new observer for a changed key, which drops
  // `keepPreviousData`, so a changed worktree would flash a loading block.
  const blobQuery = (side: "old" | "new") => ({
    queryKey: ["diff.blob", taskId, path, side, version],
    queryFn: ({ signal }: { signal: AbortSignal }) => access.loadImage(taskId, path, side, signal),
    enabled: sides[side],
    // After the worktree changed, the old image stays until the new one is there.
    placeholderData: keepPreviousData,
    ...(version === null ? {} : { staleTime: Infinity }),
  });
  const oldQuery = useQuery(blobQuery("old"));
  const newQuery = useQuery(blobQuery("new"));
  // A side the status does not have counts as absent, also while `keepPreviousData` still hands
  // out its data from before the file was added or deleted.
  const shown = [sides.old ? oldQuery : undefined, sides.new ? newQuery : undefined];
  const before = useDecodedImage(shown[0]?.data);
  const after = useDecodedImage(shown[1]?.data);
  const [outline, setOutline] = useState(true);
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [swipe, setSwipe] = useState(50);
  const [opacity, setOpacity] = useState(50);
  const [tolerance, setTolerance] = useState(0);
  const [showBefore, setShowBefore] = useState(false);
  const deferredTolerance = useDeferredValue(tolerance);

  const shownBefore = typeof before === "object" ? before : null;
  const shownAfter = typeof after === "object" ? after : null;
  const pixels = useMemo(
    () =>
      shownBefore === null || shownAfter === null ? null : readPixels(shownBefore, shownAfter),
    [shownBefore, shownAfter],
  );
  const diff = useMemo(
    () =>
      pixels === null
        ? null
        : comparePixels(
            pixels.before,
            pixels.after,
            pixels.width,
            pixels.height,
            deferredTolerance,
          ),
    [pixels, deferredTolerance],
  );

  const failed = shown.find((query) => query?.isError);
  if (failed?.isError) {
    return (
      <p className={styles.note}>
        <span>{failed.error.message}</span>
        <TextButton
          onClick={() => {
            for (const query of shown) if (query?.isError) void query.refetch();
          }}
        >
          Load image again
        </TextButton>
      </p>
    );
  }
  if ((sides.old && before === undefined) || (sides.new && after === undefined)) {
    return (
      <div className={styles.loading} style={{ height: IMAGE_ESTIMATE }} aria-busy="true">
        Loading image.
      </div>
    );
  }

  const notes = (
    <>
      {before === "error" ? (
        <p className={styles.note}>The before version of this image cannot be shown.</p>
      ) : null}
      {after === "error" ? (
        <p className={styles.note}>The after version of this image cannot be shown.</p>
      ) : null}
    </>
  );
  const only = shownBefore ?? shownAfter;
  if (only === null) return <div className={styles.image}>{notes}</div>;

  const both = shownBefore !== null && shownAfter !== null;
  const width = Math.max(shownBefore?.width ?? 0, shownAfter?.width ?? 0);
  const height = Math.max(shownBefore?.height ?? 0, shownAfter?.height ?? 0);
  const layer = (decoded: Decoded, label: "before" | "after", style?: CSSProperties) => (
    <div className={styles.layer} style={style}>
      <img
        src={decoded.url}
        alt={`${path} ${label}`}
        draggable={false}
        style={{
          width: `${String((decoded.width / width) * 100)}%`,
          height: `${String((decoded.height / height) * 100)}%`,
        }}
      />
    </div>
  );
  const outlines =
    both && outline && diff !== null && diff.regions.length > 0 ? <Outlines diff={diff} /> : null;
  const frame = { width, height, zoom };

  function swipeTo(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    setSwipe(Math.min(100, Math.max(0, ((event.clientX - box.left) / box.width) * 100)));
  }

  let controls: ReactNode = null;
  let stage: ReactNode;
  if (!both) {
    stage = <Frame {...frame}>{layer(only, only === shownBefore ? "before" : "after")}</Frame>;
  } else if (mode === "side") {
    stage = (
      <div className={styles.pair} data-zoomed={zoom === "fit" ? undefined : ""}>
        <figure className={styles.side}>
          <figcaption>Before</figcaption>
          <Frame {...frame}>
            {layer(shownBefore, "before")}
            {outlines}
          </Frame>
        </figure>
        <figure className={styles.side}>
          <figcaption>After</figcaption>
          <Frame {...frame}>
            {layer(shownAfter, "after")}
            {outlines}
          </Frame>
        </figure>
      </div>
    );
  } else if (mode === "swipe") {
    controls = (
      <label className={styles.range}>
        Before
        <input
          type="range"
          min={0}
          max={100}
          value={swipe}
          aria-label="Swipe position"
          onChange={(event) => {
            setSwipe(Number(event.target.value));
          }}
        />
        After
      </label>
    );
    stage = (
      <Frame
        {...frame}
        className={styles.swipe}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          swipeTo(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) swipeTo(event);
        }}
      >
        {layer(shownBefore, "before")}
        {layer(shownAfter, "after", { clipPath: `inset(0 0 0 ${String(swipe)}%)` })}
        <div className={styles.divider} style={{ left: `${String(swipe)}%` }} aria-hidden="true" />
        {outlines}
      </Frame>
    );
  } else if (mode === "onion") {
    controls = (
      <label className={styles.range}>
        Before
        <input
          type="range"
          min={0}
          max={100}
          value={opacity}
          aria-label="After opacity"
          onChange={(event) => {
            setOpacity(Number(event.target.value));
          }}
        />
        After
      </label>
    );
    stage = (
      <Frame {...frame}>
        {layer(shownBefore, "before")}
        {layer(shownAfter, "after", { opacity: opacity / 100 })}
        {outlines}
      </Frame>
    );
  } else if (mode === "flip") {
    const flip = () => {
      setShowBefore((shown) => !shown);
    };
    controls = (
      <p className={styles.range}>
        <TextButton onClick={flip}>{showBefore ? "Show after" : "Show before"}</TextButton>
        <span role="status">
          {showBefore ? "Showing the before image." : "Showing the after image."}
        </span>
      </p>
    );
    const hidden: CSSProperties = { visibility: "hidden" };
    stage = (
      // The button above is the keyboard way to flip; a click on the image is a shortcut.
      <Frame {...frame} className={styles.flip} onClick={flip}>
        {layer(shownBefore, "before", showBefore ? undefined : hidden)}
        {layer(shownAfter, "after", showBefore ? hidden : undefined)}
        {outlines}
      </Frame>
    );
  } else {
    controls = (
      <label className={styles.range}>
        Tolerance
        <input
          type="range"
          min={0}
          max={64}
          value={tolerance}
          aria-label="Tolerance"
          onChange={(event) => {
            setTolerance(Number(event.target.value));
          }}
        />
        <span className="mono">{tolerance}</span>
      </label>
    );
    stage = (
      <Frame {...frame}>
        {layer(shownAfter, "after", { filter: "grayscale(1)", opacity: 0.3 })}
        <DifferenceCanvas diff={diff} />
        {outlines}
      </Frame>
    );
  }

  const meta = [
    shownBefore === null
      ? null
      : `Before ${String(shownBefore.width)} × ${String(shownBefore.height)}, ${byteSize(shownBefore.size)}.`,
    shownAfter === null
      ? null
      : `After ${String(shownAfter.width)} × ${String(shownAfter.height)}, ${byteSize(shownAfter.size)}.`,
    both && diff !== null ? diffSentence(diff) : null,
  ].filter((part) => part !== null);

  return (
    <div className={styles.image}>
      <div className={styles.bar}>
        {both ? (
          <>
            <Segments
              label="Image comparison"
              options={IMAGE_MODES}
              value={mode}
              onChange={onModeChange}
            />
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={outline}
                onChange={(event) => {
                  setOutline(event.target.checked);
                }}
              />
              Outline changes
            </label>
          </>
        ) : null}
        <Select
          aria-label="Zoom"
          value={zoom}
          onChange={(event) => {
            setZoom(ZOOMS.find((entry) => entry.id === event.target.value)?.id ?? "fit");
          }}
        >
          {ZOOMS.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.label}
            </option>
          ))}
        </Select>
      </div>
      {notes}
      <p className={styles.meta}>{meta.join(" ")}</p>
      {controls}
      <div className={styles.scroll}>{stage}</div>
    </div>
  );
}
