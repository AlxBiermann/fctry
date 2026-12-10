import { useState, type ImgHTMLAttributes } from "react";
import type { Components } from "react-markdown";
import { TextButton } from "../../components/index.ts";

/**
 * The host of an image served by another machine (an `http:` or `https:` URL), or null for one
 * the page may show without asking: a relative path or a `data:` URL.
 */
export function remoteHost(src: string | undefined): string | null {
  if (src === undefined) return null;
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return null;
  }
  return url.protocol === "http:" || url.protocol === "https:" ? url.host : null;
}

/**
 * An image of foreign Markdown. A remote one is not fetched until the reader asks: loading it
 * would tell its server when and from where the task was opened. Until then it is a text button
 * `Load image from <host>`.
 */
export function RemoteImage({
  src,
  alt,
  title,
  width,
  height,
}: ImgHTMLAttributes<HTMLImageElement>) {
  const [load, setLoad] = useState(false);
  const host = typeof src === "string" ? remoteHost(src) : null;
  if (host === null || load) {
    return <img src={src} alt={alt} title={title} width={width} height={height} />;
  }
  return (
    <TextButton
      title={alt === undefined || alt === "" ? undefined : alt}
      onClick={(event) => {
        // The image may sit in a link; the press loads the image, it does not follow the link.
        event.preventDefault();
        event.stopPropagation();
        setLoad(true);
      }}
    >
      Load image from {host}
    </TextButton>
  );
}

/** Markdown overrides for foreign text (a ticket, a pull request description). */
export const FOREIGN_MARKDOWN: Components = { img: RemoteImage };
