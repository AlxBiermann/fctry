// @ts-check
/**
 * Dependabot alerts for `github.dependabot-alerts`. Reads one repository with GET requests only:
 * its identity and default branch head, every Dependabot alert (or one), and the open dependency
 * update pull requests of Dependabot and Renovate that name an alert's package, with the files
 * each changes. Everything GitHub answers is untrusted data: each field is checked and
 * normalized, links are rebuilt from checked identifiers, and descriptions, comments and other
 * free text are never returned. A read is all or nothing: any malformed answer, partial
 * pagination, lost access or rate limit fails it with an AlertsError and a generic message.
 */

const API = "https://api.github.com";
const REQUEST_TIMEOUT_MS = 20_000;
const PER_PAGE = 100;
/** At most this many pages of alerts or pull requests (10 000 items). */
const MAX_PAGES = 100;
/** GitHub lists at most 3000 files of a pull request, 30 pages of 100. */
const MAX_FILES = 3000;
/** At most this many update pull requests are read in detail (commits, files) per read. */
const MAX_CANDIDATES = 50;
/** Without a retry time GitHub asks to wait at least a minute; never longer than a day. */
const RETRY_DEFAULT_MS = 60_000;
const RETRY_MAX_MS = 24 * 60 * 60_000;

/** @type {readonly AlertState[]} */
const STATES = ["open", "dismissed", "auto_dismissed", "fixed"];
/** @type {ReadonlyMap<string, Alert["severity"]>} */
const SEVERITIES = new Map([
  ["critical", "critical"],
  ["high", "high"],
  ["medium", "medium"],
  ["moderate", "medium"],
  ["low", "low"],
]);

/** Dependabot's branch segment (`dependabot/<segment>/...`) to the alert's ecosystem. */
const DEPENDABOT_ECOSYSTEMS = new Map([
  ["npm_and_yarn", "npm"],
  ["bun", "npm"],
  ["pip", "pip"],
  ["uv", "pip"],
  ["bundler", "rubygems"],
  ["cargo", "rust"],
  ["composer", "composer"],
  ["go_modules", "go"],
  ["maven", "maven"],
  ["gradle", "maven"],
  ["nuget", "nuget"],
  ["github_actions", "actions"],
  ["hex", "erlang"],
  ["mix", "erlang"],
  ["pub", "pub"],
  ["swift", "swift"],
]);

/** The ecosystem of a changed file, for Renovate whose branch does not name it. */
const FILE_ECOSYSTEMS = /** @type {[RegExp, string][]} */ ([
  [
    /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/,
    "npm",
  ],
  [
    /(^|\/)(requirements[\w.-]*\.txt|Pipfile(\.lock)?|poetry\.lock|pyproject\.toml|uv\.lock)$/,
    "pip",
  ],
  [/(^|\/)(Gemfile(\.lock)?|[\w.-]+\.gemspec)$/, "rubygems"],
  [/(^|\/)Cargo\.(toml|lock)$/, "rust"],
  [/(^|\/)go\.(mod|sum)$/, "go"],
  [/(^|\/)composer\.(json|lock)$/, "composer"],
  [/(^|\/)(pom\.xml|build\.gradle(\.kts)?|gradle\.lockfile|libs\.versions\.toml)$/, "maven"],
  [
    /(^|\/)([\w.-]+\.(cs|fs|vb)proj|packages\.(config|lock\.json)|Directory\.Packages\.props)$/,
    "nuget",
  ],
  [/(^|\/)(\.github\/workflows\/[\w.-]+\.ya?ml|action\.ya?ml)$/, "actions"],
  [/(^|\/)mix\.(exs|lock)$/, "erlang"],
  [/(^|\/)pubspec\.(yaml|lock)$/, "pub"],
  [/(^|\/)Package\.(swift|resolved)$/, "swift"],
]);

const GHSA = /^GHSA(?:-[23456789cfghjmpqrvwx]{4}){3}$/i;
const CVE = /^CVE-\d{4}-\d{4,19}$/i;
const ECOSYSTEM = /^[a-z][a-z0-9_.-]{0,39}$/i;
/** npm scopes, Maven coordinates, Go and Swift module paths, Composer vendors. */
const PACKAGE = /^[A-Za-z0-9@_~.][\w@./:+~-]{0,213}$/;
const VERSION = /^[\w.+~-]{1,128}$/;
/** A target version from a title or commit trailer: starts with a digit once a `v` is dropped. */
const TARGET = /^\d[\w.+~-]{0,127}$/;
const RANGE = /^[\w .,<>=!~^*|+-]{1,256}$/;
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;
/** Any character outside printable ASCII and non-control Unicode. */
const CONTROL = /[^ -~\u00a0-\uffff]/;
/** Conventional commit prefixes like `build(deps):` or `chore(deps-dev)!:`. */
const PREFIX = String.raw`(?:[\w-]+(?:\([\w./-]+\))?!?:\s*)?`;
const DEPENDABOT_TITLE = new RegExp(
  `^${PREFIX}bump (\\S+) from (\\S+) to (\\S+?)(?: in \\S+)?$`,
  "i",
);
const RENOVATE_TITLE = new RegExp(
  `^${PREFIX}update (?:dependency |module |package |gem |crate |plugin )?(\\S+?)(?: action| digest| docker tag| image)? to (\\S+?)(?: \\((?:major|minor|patch)\\))?(?: \\[security\\])?$`,
  "i",
);

/**
 * @typedef {"open" | "dismissed" | "auto_dismissed" | "fixed"} AlertState
 */

/**
 * One Dependabot alert, normalized. Links are rebuilt from the repository and identifiers.
 * @typedef {object} Alert
 * @property {number} number
 * @property {AlertState} state
 * @property {string} createdAt ISO
 * @property {string} updatedAt ISO
 * @property {string | null} fixedAt ISO
 * @property {"critical" | "high" | "medium" | "low"} severity
 * @property {string} ecosystem lower case, like npm
 * @property {string} package
 * @property {string} manifest repo-relative path; '' when GitHub names none
 * @property {"runtime" | "development" | "unknown"} scope
 * @property {"direct" | "transitive" | "unknown"} relationship
 * @property {string} ghsa
 * @property {string | null} cve
 * @property {{version: string, score: number} | null} cvss
 * @property {string} range the advisory's vulnerable range, not the installed version
 * @property {string | null} patched the first patched version
 * @property {string} url
 * @property {string} advisoryUrl
 */

/**
 * An open dependency update pull request for one package of an open alert.
 * @typedef {object} Pull
 * @property {number} number
 * @property {string} url
 * @property {string} package
 * @property {string} ecosystem
 * @property {string | null} target the version it updates to, when its title or commit names one
 * @property {string} headSha immutable pull request head to verify locally
 * @property {string[]} manifests the files it changes, sorted; [] when not known for sure
 */

/**
 * What a read returns; the connector adds `ok` and `connectionId`.
 * @typedef {object} DependabotRead
 * @property {string} repo `owner/name` of the project's origin
 * @property {string} repoId GitHub's stable repository id
 * @property {string} defaultBranch
 * @property {string} revision the commit at the head of the default branch
 * @property {Alert[]} alerts
 * @property {Pull[]} pulls
 */

/**
 * @typedef {"disabled" | "disconnected" | "unmapped" | "denied" | "rate_limit" | "incomplete"} FailureCode
 */

/**
 * @typedef {object} Context
 * @property {string} token
 * @property {string} slug `owner/name`
 * @property {string} base `/repos/owner/name`
 * @property {number} repoId 0 until the repository was read
 * @property {() => void} check throws an AlertsError when the read must stop
 */

/** Why a read failed; `message` is generic and holds nothing GitHub wrote. */
export class AlertsError extends Error {
  /**
   * @param {FailureCode} code
   * @param {string} message
   * @param {string | null} [retryAt]
   */
  constructor(code, message, retryAt = null) {
    super(message);
    this.code = code;
    this.retryAt = retryAt;
  }
}

/** @param {string} message */
const incomplete = (message) => new AlertsError("incomplete", message);

/**
 * @param {unknown} value
 * @param {string} what
 * @returns {Record<string, unknown>}
 */
function record(value, what) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw incomplete(`GitHub returned ${what} that fctry cannot read.`);
  }
  return /** @type {Record<string, unknown>} */ (value);
}

/** @param {unknown} value */
const positive = (value) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;

/**
 * A repo-relative path without `..`, absolute or empty segments, backslashes or control
 * characters; null otherwise.
 * @param {unknown} value
 */
function safePath(value) {
  if (typeof value !== "string" || value === "" || value.length > 1024) return null;
  if (CONTROL.test(value) || value.includes("\\")) return null;
  const segments = value.split("/");
  return segments.some((segment) => segment === "" || segment === "." || segment === "..")
    ? null
    : value;
}

/** @param {unknown} value */
function safePackage(value) {
  if (typeof value !== "string" || !PACKAGE.test(value)) return null;
  return value.split("/").some((segment) => segment === "." || segment === "..") ? null : value;
}

/**
 * A target version without a leading `v`; null unless it starts with a digit.
 * @param {string} value
 */
function targetOf(value) {
  const version = /^v\d/i.test(value) ? value.slice(1) : value;
  return TARGET.test(version) ? version : null;
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function isoOf(value) {
  if (typeof value !== "string" || !ISO.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/**
 * The package key alerts and pull requests are matched on: case-insensitive, and pip's
 * `-`, `_` and `.` count as one.
 * @param {string} ecosystem
 * @param {string} name
 */
function keyOf(ecosystem, name) {
  return `${ecosystem}\u0000${looseName(name)}`;
}

/** @param {string} name */
function looseName(name) {
  return name.toLowerCase().replace(/[-_.]+/g, "-");
}

/**
 * When GitHub asks to wait: the ISO time to retry at, or null for an answer that is not a rate
 * limit. Uses `Retry-After` (seconds or a date), else `x-ratelimit-reset` once the limit is used
 * up, else a minute; kept between a second and a day from now.
 * @param {Response} response
 * @param {boolean} saysRateLimit a 403 whose body says it is a (secondary) rate limit
 */
function retryAtOf(response, saysRateLimit) {
  const { status, headers } = response;
  if (status !== 429 && status !== 403) return null;
  const after = headers.get("retry-after")?.trim() ?? null;
  const usedUp = headers.get("x-ratelimit-remaining")?.trim() === "0";
  if (status === 403 && after === null && !usedUp && !saysRateLimit) return null;
  const now = Date.now();
  /** @type {number | null} */
  let at = null;
  if (after !== null) {
    if (/^\d{1,9}$/.test(after)) at = now + Number(after) * 1000;
    else if (!/^\d/.test(after) && Number.isFinite(Date.parse(after))) at = Date.parse(after);
  }
  const reset = headers.get("x-ratelimit-reset")?.trim() ?? "";
  if (at === null && usedUp && /^\d{1,12}$/.test(reset)) at = Number(reset) * 1000;
  at ??= now + RETRY_DEFAULT_MS;
  return new Date(Math.min(Math.max(at, now + 1000), now + RETRY_MAX_MS)).toISOString();
}

/**
 * GETs an API path and answers its JSON body and `Link` header. Never follows a redirect: a
 * moved repository is unmapped until its origin is updated.
 * @param {Context} context
 * @param {string} path
 * @param {{ denied: string, missing?: string }} messages for 403/404, and 404 when it differs
 * @returns {Promise<{ body: unknown, link: string }>}
 */
async function get(context, path, messages) {
  context.check();
  let response;
  try {
    response = await fetch(`${API}${path}`, {
      method: "GET",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${context.token}`,
        "user-agent": "fctry-github-connector",
        "x-github-api-version": "2022-11-28",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    context.check();
    throw incomplete("GitHub could not be reached. Read again later.");
  }
  context.check();
  const { status } = response;
  if (status >= 200 && status < 300) {
    let body;
    try {
      body = await response.json();
    } catch {
      throw incomplete("GitHub answered with a body that is not JSON.");
    }
    context.check();
    return { body, link: response.headers.get("link") ?? "" };
  }
  // The body is only classified, never kept or shown.
  const said = status === 403 ? await response.json().catch(() => null) : null;
  await response.body?.cancel().catch(() => undefined);
  if (status === 401) {
    throw new AlertsError(
      "disconnected",
      "GitHub rejected the token. Save a valid token in the GitHub connector.",
    );
  }
  const saysRateLimit = typeof said?.message === "string" && /rate limit/i.test(said.message);
  const retryAt = retryAtOf(response, saysRateLimit);
  if (retryAt !== null) {
    throw new AlertsError(
      "rate_limit",
      `GitHub's rate limit was reached. Retry after ${retryAt}.`,
      retryAt,
    );
  }
  if (status >= 300 && status < 400) {
    throw new AlertsError(
      "unmapped",
      `GitHub moved ${context.slug}. Point the project's origin at the repository's address.`,
    );
  }
  if (status === 404 && messages.missing !== undefined) throw incomplete(messages.missing);
  if (status === 403 || status === 404) throw new AlertsError("denied", messages.denied);
  throw incomplete(`GitHub answered ${String(status)}. Read again later.`);
}

/**
 * The cursor of the page after this one, from `Link: rel="next"`: the same list of the same
 * repository (by name or by id), on api.github.com. Only its `after` or `page` is kept; every
 * other parameter stays fctry's own.
 * @param {Context} context
 * @param {string} suffix the list's path after the repository, like `/dependabot/alerts`
 * @param {string} link
 * @returns {[string, string] | null}
 */
function nextCursor(context, suffix, link) {
  if (!link.trim()) return null;
  const malformed = () => incomplete("GitHub returned an unreadable pagination link.");
  let target = null;
  for (const entry of link.split(/,\s*(?=<)/)) {
    const match = /^\s*<([^>]+)>(.*)$/.exec(entry);
    if (!match) throw malformed();
    let relation;
    const params = (match[2] ?? "").trimEnd();
    const param = /\s*;\s*([\w.-]+)\s*=\s*(?:"([^"]*)"|([^\s,;"]+))/y;
    while (param.lastIndex < params.length) {
      const field = param.exec(params);
      if (!field) throw malformed();
      if (field[1]?.toLowerCase() !== "rel") continue;
      if (relation !== undefined) throw malformed();
      relation = (field[2] ?? field[3] ?? "").trim().toLowerCase();
    }
    if (!relation) throw malformed();
    if (relation.split(/\s+/).includes("next")) {
      if (target !== null) throw malformed();
      target = match[1] ?? "";
    }
  }
  if (target === null) return null;
  let url;
  try {
    url = new URL(target);
  } catch {
    throw incomplete("GitHub named a next page that is not a URL.");
  }
  const path = url.pathname.toLowerCase();
  const own =
    path === `${context.base}${suffix}`.toLowerCase() ||
    path === `/repositories/${String(context.repoId)}${suffix}`.toLowerCase();
  if (url.origin !== API || url.username !== "" || url.password !== "" || !own) {
    throw incomplete("GitHub named a next page outside the list.");
  }
  const after = url.searchParams.get("after");
  if (after !== null && /^[\w=+/-]{1,512}$/.test(after)) return ["after", after];
  const page = url.searchParams.get("page");
  if (page !== null && /^[1-9]\d{0,5}$/.test(page)) return ["page", page];
  throw incomplete("GitHub named a next page without a cursor.");
}

/**
 * Every item of a list of the repository, page by page, all or none.
 * @param {Context} context
 * @param {string} suffix like `/dependabot/alerts`
 * @param {Record<string, string>} query
 * @param {{ denied: string }} messages
 * @param {number} maxPages
 * @returns {Promise<unknown[]>}
 */
async function getPages(context, suffix, query, messages, maxPages) {
  /** @type {unknown[]} */
  const items = [];
  const seen = new Set();
  /** @type {[string, string] | null} */
  let cursor = null;
  for (let page = 0; ; page += 1) {
    if (page >= maxPages) throw incomplete("GitHub returned more pages than fctry reads.");
    const params = new URLSearchParams({ ...query, per_page: String(PER_PAGE) });
    if (cursor !== null) params.set(cursor[0], cursor[1]);
    const { body, link } = await get(context, `${context.base}${suffix}?${params}`, messages);
    if (!Array.isArray(body)) throw incomplete("GitHub answered a page without a list.");
    items.push(...body);
    const next = nextCursor(context, suffix, link);
    if (next === null) return items;
    const key = next.join("=");
    if (seen.has(key)) throw incomplete("GitHub repeated a page.");
    seen.add(key);
    cursor = next;
  }
}

/**
 * The repository's id, default branch and the commit at its head. A repository GitHub answers
 * under another name is not the project's mapping.
 * @param {Context} context
 */
async function identity(context) {
  const denied = `GitHub does not show ${context.slug} to the token.`;
  const repo = record((await get(context, context.base, { denied })).body, "a repository");
  const id = positive(repo.id);
  const branch = repo.default_branch;
  if (id === null || typeof repo.full_name !== "string") {
    throw incomplete("GitHub returned a repository that fctry cannot read.");
  }
  if (repo.full_name.toLowerCase() !== context.slug.toLowerCase()) {
    throw new AlertsError(
      "unmapped",
      `GitHub answers for ${context.slug} with another repository. Check the project's origin.`,
    );
  }
  if (
    typeof branch !== "string" ||
    !/^[\w.-]+(?:\/[\w.-]+)*$/.test(branch) ||
    branch.length > 255 ||
    branch.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock")) ||
    branch.includes("..")
  ) {
    throw incomplete("GitHub returned a default branch that fctry cannot read.");
  }
  const encoded = branch.split("/").map(encodeURIComponent).join("/");
  const ref = record(
    (await get(context, `${context.base}/git/ref/heads/${encoded}`, { denied })).body,
    "a branch",
  );
  const object = ref.object === undefined ? null : record(ref.object, "a branch");
  const sha = object?.sha;
  if (
    ref.ref !== `refs/heads/${branch}` ||
    object?.type !== "commit" ||
    typeof sha !== "string" ||
    !SHA.test(sha)
  ) {
    throw incomplete("GitHub returned a branch head that fctry cannot read.");
  }
  return { id, defaultBranch: branch, revision: sha };
}

/** Keep a numeric score, never the advisory's free text or vector.
 * @param {Record<string, unknown>} advisory */
function cvssOf(advisory) {
  const scores = advisory.cvss_severities;
  if (typeof scores === "object" && scores !== null) {
    const versions = /** @type {Record<string, unknown>} */ (scores);
    for (const version of ["v4", "v3"]) {
      const score = scoreOf(versions[`cvss_${version}`]);
      if (score !== null) return { version, score };
    }
  }
  const score = scoreOf(advisory.cvss);
  return score === null ? null : { version: "", score };
}

/** @param {unknown} value */
function scoreOf(value) {
  if (typeof value !== "object" || value === null || !("score" in value)) return null;
  const { score } = value;
  return typeof score === "number" && score >= 0 && score <= 10 ? score : null;
}

/**
 * One alert as GitHub answers it, checked and normalized; it must belong to the repository.
 * @param {Context} context
 * @param {unknown} raw
 * @returns {Alert}
 */
function alertOf(context, raw) {
  const alert = record(raw, "an alert");
  const number = positive(alert.number);
  const which = number === null ? "an alert" : `alert #${String(number)}`;
  /** @param {string} what */
  const bad = (what) => incomplete(`GitHub returned ${which} with ${what} that fctry cannot read.`);
  if (number === null) throw bad("a number");
  const dependency = record(alert.dependency, "an alert");
  const advisory = record(alert.security_advisory, "an advisory");
  const vulnerability = record(alert.security_vulnerability, "a vulnerability");
  const affected = record(vulnerability.package ?? dependency.package, "an affected package");
  if (dependency.package != null && vulnerability.package != null) {
    const declared = record(dependency.package, "a dependency");
    if (declared.ecosystem !== affected.ecosystem || declared.name !== affected.name)
      throw bad("conflicting package identities");
  }
  const state = STATES.find((candidate) => candidate === alert.state);
  if (state === undefined) throw bad("a state");
  const createdAt = isoOf(alert.created_at);
  const updatedAt = isoOf(alert.updated_at);
  if (createdAt === null || updatedAt === null) throw bad("a time");
  const fixedGiven = alert.fixed_at !== null && alert.fixed_at !== undefined;
  const fixedAt = fixedGiven ? isoOf(alert.fixed_at) : null;
  if (fixedGiven && fixedAt === null) throw bad("a time");
  const level = vulnerability.severity ?? advisory.severity;
  const severity = typeof level === "string" ? SEVERITIES.get(level.toLowerCase()) : undefined;
  if (severity === undefined) throw bad("a severity");
  const ecosystem = affected.ecosystem;
  if (typeof ecosystem !== "string" || !ECOSYSTEM.test(ecosystem)) throw bad("an ecosystem");
  const name = safePackage(affected.name);
  if (name === null) throw bad("a package");
  // GitHub may root the path at the repository (`/package-lock.json`); one leading slash goes.
  const path = dependency.manifest_path;
  const relative =
    typeof path === "string" && path.startsWith("/") && !path.startsWith("//")
      ? path.slice(1)
      : path;
  const manifest =
    relative === null || relative === undefined || relative === "" ? "" : safePath(relative);
  if (manifest === null) throw bad("a manifest");
  const ghsa = advisory.ghsa_id;
  if (typeof ghsa !== "string" || !GHSA.test(ghsa)) throw bad("an advisory");
  const cveId = advisory.cve_id;
  const cve = cveId === null || cveId === undefined || cveId === "" ? null : cveId;
  if (cve !== null && (typeof cve !== "string" || !CVE.test(cve))) throw bad("a CVE");
  const range = vulnerability.vulnerable_version_range;
  if (typeof range !== "string" || !RANGE.test(range.trim())) throw bad("a range");
  const first = vulnerability.first_patched_version;
  const identifier =
    first === null || first === undefined ? null : record(first, "an alert").identifier;
  const patched = typeof identifier === "string" && VERSION.test(identifier) ? identifier : null;
  if (patched === null && identifier !== null) throw bad("a patched version");
  const url = `https://github.com/${context.slug}/security/dependabot/${String(number)}`;
  if (typeof alert.html_url !== "string" || alert.html_url.toLowerCase() !== url.toLowerCase()) {
    throw bad("a link to another repository");
  }
  const normalizedGhsa = `GHSA${ghsa.slice(4).toLowerCase()}`;
  return {
    number,
    state,
    createdAt,
    updatedAt,
    fixedAt,
    severity,
    ecosystem: ecosystem.toLowerCase(),
    package: name,
    manifest,
    scope:
      dependency.scope === "runtime" || dependency.scope === "development"
        ? dependency.scope
        : "unknown",
    relationship:
      dependency.relationship === "direct" || dependency.relationship === "transitive"
        ? dependency.relationship
        : "unknown",
    ghsa: normalizedGhsa,
    cve: cve === null ? null : cve.toUpperCase(),
    cvss: cvssOf(advisory),
    range: range.trim(),
    patched,
    url,
    advisoryUrl: `https://github.com/advisories/${normalizedGhsa}`,
  };
}

/** @param {string} slug */
const alertsDenied = (slug) =>
  `GitHub refused the Dependabot alerts of ${slug}. The token needs the repository permission Dependabot alerts: read (fine-grained) or the security_events scope (classic), and Dependabot alerts must be on.`;

/**
 * Every alert of every state, all pages; each number once.
 * @param {Context} context
 */
async function listAlerts(context) {
  const items = await getPages(
    context,
    "/dependabot/alerts",
    { state: STATES.join(",") },
    { denied: alertsDenied(context.slug) },
    MAX_PAGES,
  );
  const alerts = items.map((item) => alertOf(context, item));
  const numbers = new Set(alerts.map((alert) => alert.number));
  if (numbers.size !== alerts.length) throw incomplete("GitHub returned an alert twice.");
  return alerts.sort((a, b) => a.number - b.number);
}

/**
 * @param {Context} context
 * @param {number} number
 */
async function oneAlert(context, number) {
  const { body } = await get(context, `${context.base}/dependabot/alerts/${String(number)}`, {
    denied: alertsDenied(context.slug),
    missing: `GitHub has no Dependabot alert #${String(number)} in ${context.slug}.`,
  });
  const alert = alertOf(context, body);
  if (alert.number !== number) throw incomplete("GitHub returned a different alert.");
  return alert;
}

/**
 * The package and target of a Dependabot or Renovate title naming one update; null otherwise.
 * @param {"dependabot" | "renovate"} bot
 * @param {unknown} title
 * @returns {{ package: string, target: string | null } | null}
 */
function titleUpdate(bot, title) {
  if (typeof title !== "string" || title.length > 512 || CONTROL.test(title)) return null;
  const match = (bot === "dependabot" ? DEPENDABOT_TITLE : RENOVATE_TITLE).exec(title.trim());
  const name = safePackage(match?.[1]);
  const to = bot === "dependabot" ? match?.[3] : match?.[2];
  if (name === null || to === undefined) return null;
  return { package: name, target: targetOf(to) };
}

/**
 * The updates a Dependabot commit message lists in its `updated-dependencies:` trailer.
 * @param {string} message
 * @returns {{ package: string, target: string | null }[]}
 */
function trailerUpdates(message) {
  /** @type {{ package: string, target: string | null }[]} */
  const updates = [];
  /** @type {{ package: string, target: string | null } | null} */
  let current = null;
  for (const line of message.split("\n").slice(0, 5000)) {
    const name = /^- dependency-name: (\S+)\s*$/.exec(line);
    if (name !== null) {
      const valid = safePackage(name[1]);
      current = valid === null ? null : { package: valid, target: null };
      if (current !== null) updates.push(current);
      continue;
    }
    const version = /^ {2}dependency-version: (\S+)\s*$/.exec(line);
    if (version !== null && current !== null) current.target = targetOf(version[1] ?? "");
    else if (!line.startsWith("  ")) current = null;
  }
  return updates;
}

/**
 * The single ecosystem of a set of changed files; '' for none or several.
 * @param {string[]} files
 */
function ecosystemOfFiles(files) {
  const found = new Set();
  for (const file of files) {
    const hit = FILE_ECOSYSTEMS.find(([pattern]) => pattern.test(file));
    if (hit !== undefined) found.add(hit[1]);
  }
  return found.size === 1 ? /** @type {string} */ ([...found][0]) : "";
}

/**
 * The files a pull request changes, sorted; null when GitHub cannot list them all or names one
 * fctry does not accept.
 * @param {Context} context
 * @param {number} number
 */
async function changedFiles(context, number) {
  const items = await getPages(
    context,
    `/pulls/${String(number)}/files`,
    {},
    { denied: `GitHub does not show the pull requests of ${context.slug} to the token.` },
    MAX_FILES / PER_PAGE,
  );
  if (items.length >= MAX_FILES) return null;
  const files = new Set();
  for (const item of items) {
    const entry = record(item, "a changed file");
    const file = safePath(entry.filename);
    if (file === null) return null;
    files.add(file);
  }
  return [...files].sort();
}

/**
 * The updates the commits of a Dependabot pull request list (a group or several packages).
 * @param {Context} context
 * @param {number} number
 */
async function commitUpdates(context, number) {
  const items = await getPages(
    context,
    `/pulls/${String(number)}/commits`,
    {},
    { denied: `GitHub does not show the pull requests of ${context.slug} to the token.` },
    3,
  );
  /** @type {Map<string, { package: string, target: string | null }>} */
  const updates = new Map();
  for (const item of items) {
    const commit = record(record(item, "a commit").commit, "a commit");
    const message = commit.message;
    if (typeof message !== "string" || message.length > 65_536) continue;
    for (const update of trailerUpdates(message)) updates.set(update.package, update);
  }
  return [...updates.values()];
}

/**
 * The open Dependabot and Renovate pull requests against the default branch, from the
 * repository itself, that update a package of `open`: one Pull per package, with the files it
 * changes. A title that names no single package is read from Dependabot's commit trailer.
 * @param {Context} context
 * @param {string} defaultBranch
 * @param {Alert[]} open
 * @returns {Promise<Pull[]>}
 */
async function dependencyPulls(context, defaultBranch, open) {
  const keys = new Set(open.map((alert) => keyOf(alert.ecosystem, alert.package)));
  const names = new Set(open.map((alert) => looseName(alert.package)));
  const ecosystems = new Set(open.map((alert) => alert.ecosystem));
  const denied = `GitHub does not show the pull requests of ${context.slug} to the token.`;
  const items = await getPages(context, "/pulls", { state: "open" }, { denied }, MAX_PAGES);
  /**
   * @type {{ number: number, url: string, headSha: string, bot: "dependabot" | "renovate", ecosystem: string,
   *   updates: { package: string, target: string | null }[] | null }[]}
   */
  const candidates = [];
  for (const item of items) {
    const pull = record(item, "a pull request");
    const number = positive(pull.number);
    const user = record(pull.user, "a pull request");
    const head = record(pull.head, "a pull request");
    const base = record(pull.base, "a pull request");
    if (number === null || typeof head.ref !== "string" || typeof base.ref !== "string") {
      throw incomplete("GitHub returned a pull request that fctry cannot read.");
    }
    const url = `https://github.com/${context.slug}/pull/${String(number)}`;
    if (typeof pull.html_url !== "string" || pull.html_url.toLowerCase() !== url.toLowerCase()) {
      throw incomplete(`GitHub returned pull request #${String(number)} of another repository.`);
    }
    const bot =
      user.login === "dependabot[bot]" && head.ref.startsWith("dependabot/")
        ? "dependabot"
        : user.login === "renovate[bot]" && head.ref.startsWith("renovate/")
          ? "renovate"
          : null;
    // A fork's branch, or one against another base, does not change the default branch.
    const headRepo = head.repo;
    const fromHere =
      typeof headRepo === "object" &&
      headRepo !== null &&
      "id" in headRepo &&
      headRepo.id === context.repoId;
    if (bot === null || base.ref !== defaultBranch || !fromHere) continue;
    const headSha = head.sha;
    if (typeof headSha !== "string" || !SHA.test(headSha)) {
      throw incomplete("GitHub did not identify the head of an update pull request.");
    }
    const update = titleUpdate(bot, pull.title);
    if (bot === "renovate") {
      if (update !== null && names.has(looseName(update.package))) {
        candidates.push({ number, url, headSha, bot, ecosystem: "", updates: [update] });
      }
      continue;
    }
    const ecosystem = DEPENDABOT_ECOSYSTEMS.get(head.ref.split("/")[1] ?? "");
    if (ecosystem === undefined || !ecosystems.has(ecosystem)) continue;
    if (update === null) candidates.push({ number, url, headSha, bot, ecosystem, updates: null });
    else if (keys.has(keyOf(ecosystem, update.package))) {
      candidates.push({ number, url, headSha, bot, ecosystem, updates: [update] });
    }
  }
  if (candidates.length > MAX_CANDIDATES) {
    throw incomplete("More open dependency update pull requests than fctry reads.");
  }
  /** @type {Pull[]} */
  const pulls = [];
  for (const candidate of candidates) {
    const updates = candidate.updates ?? (await commitUpdates(context, candidate.number));
    if (
      candidate.bot === "dependabot" &&
      !updates.some((update) => keys.has(keyOf(candidate.ecosystem, update.package)))
    ) {
      continue;
    }
    const files = await changedFiles(context, candidate.number);
    const ecosystem =
      candidate.bot === "renovate" ? ecosystemOfFiles(files ?? []) : candidate.ecosystem;
    for (const update of updates) {
      if (!keys.has(keyOf(ecosystem, update.package))) continue;
      pulls.push({
        number: candidate.number,
        url: candidate.url,
        headSha: candidate.headSha,
        package: update.package,
        ecosystem,
        target: update.target,
        manifests: files ?? [],
      });
    }
  }
  return pulls.sort((a, b) => a.number - b.number || a.package.localeCompare(b.package));
}

/**
 * Reads the Dependabot alerts of `owner/name` (all of them, or alert `number`) and the open
 * dependency update pull requests for the packages of its open alerts, bound to the repository's
 * id and default branch head: a repository or head that changes during the read fails it.
 * `check` runs around every request and throws an AlertsError to stop the read.
 * @param {{ token: string, owner: string, name: string, number?: number | undefined, check: () => void }} options
 * @returns {Promise<DependabotRead>}
 */
export async function readDependabot({ token, owner, name, number, check }) {
  const slug = `${owner}/${name}`;
  /** @type {Context} */
  const context = { token, slug, base: `/repos/${owner}/${name}`, repoId: 0, check };
  const before = await identity(context);
  context.repoId = before.id;
  const alerts =
    number === undefined ? await listAlerts(context) : [await oneAlert(context, number)];
  const open = alerts.filter((alert) => alert.state === "open");
  const pulls = open.length === 0 ? [] : await dependencyPulls(context, before.defaultBranch, open);
  const after = await identity(context);
  if (after.id !== before.id || after.defaultBranch !== before.defaultBranch) {
    throw incomplete("The repository changed during the read. Read again.");
  }
  if (after.revision !== before.revision) {
    throw incomplete("The default branch moved during the read. Read again.");
  }
  return {
    repo: slug,
    repoId: String(before.id),
    defaultBranch: before.defaultBranch,
    revision: before.revision,
    alerts,
    pulls,
  };
}
