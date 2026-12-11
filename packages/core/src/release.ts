import { z } from "zod";
import { timestampSchema } from "./schemas/common.ts";

export const NPM_PACKAGE = "@alxbiermann/fctry";
export const LATEST_RELEASE_URL = `https://registry.npmjs.org/${NPM_PACKAGE}/latest`;

const latestManifestSchema = z.object({ version: z.string().min(1) });

/** The version of the `latest` dist-tag on npm; throws when the registry does not answer with one. */
export async function fetchLatestVersion(timeoutMs = 5_000): Promise<string> {
  const response = await fetch(LATEST_RELEASE_URL, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error(`The npm registry answered ${String(response.status)}`);
  return latestManifestSchema.parse(await response.json()).version;
}

/** `release.status`: the running version and the newest release on npm. */
export const releaseStatusSchema = z.strictObject({
  /** The running daemon's version. */
  current: z.string(),
  /** The newest release on npm; null while the check is off or never answered. */
  latest: z.string().nullable(),
  /** `latest` is newer than `current`. */
  updateAvailable: z.boolean(),
  /** When the registry last answered; null while the check is off or it never answered. */
  checkedAt: timestampSchema.nullable(),
  /** `config.updateCheck`. */
  checking: z.boolean(),
});
export type ReleaseStatus = z.infer<typeof releaseStatusSchema>;
