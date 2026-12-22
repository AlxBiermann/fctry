import type { Card } from "@fctry/core";

type Update = NonNullable<Card["update"]>;

/** `Bump `, `build(deps): bump `: how update titles start before they name the package. */
const VERB = /^(?:[\w-]+(?:\([^)]*\))?!?:\s*)?(?:bump|update|upgrade)\s+/i;

/**
 * The short title of a card whose title only spells out its update: the package and whatever
 * follows the versions (`vitest in /apps/web`), since the versions have a line of their own. Null
 * for a title that says anything else; it stays as it is.
 */
export function updateTitle(title: string, update: Update): string | null {
  const verb = VERB.exec(title)?.[0];
  if (verb === undefined || update.from === "" || update.to === "") return null;
  const named = `${update.package} from ${update.from} to ${update.to}`;
  if (!title.startsWith(named, verb.length)) return null;
  const rest = title.slice(verb.length + named.length);
  return rest === "" || /^\s/.test(rest) ? `${update.package}${rest}` : null;
}

/** `5.1.0 to 5.2.0, minor`; what is not known is left out, empty when nothing is. */
export function updateVersions({ from, to, semver }: Update): string {
  const versions = from === "" || to === "" ? "" : `${from} to ${to}`;
  const bump = semver === "unknown" ? "" : semver;
  return [versions, bump].filter((part) => part !== "").join(", ");
}
