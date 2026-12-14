// @ts-check
/**
 * Evidence for Dependabot alerts that GitHub has already reported: which version a project
 * resolves at the default branch revision GitHub named, and whether a known patched release can
 * be reached with a plain version bump, needs a migration plan or needs a human decision.
 *
 * Nothing here scans for vulnerabilities or contacts a registry. The only evidence is the alert
 * itself and the blobs of one immutable commit, read with `git ls-tree` and `git cat-file`: no
 * worktree, index, hooks, filters, replace refs or lazy fetches, and no project script runs.
 * Paths come from the alert and are checked to be plain repository paths before git sees them.
 * Only npm with a package-lock.json (or npm-shrinkwrap.json) v2 or v3 is supported; anything
 * else, or evidence that disagrees with itself, ends in `decision` instead of a guessed bump.
 */
/** @import { Project } from "@fctry/plugin-sdk" */
import { execFile } from "node:child_process";

/**
 * One Dependabot alert as the GitHub connector normalizes it.
 * @typedef {object} Alert
 * @property {number} number
 * @property {"open" | "dismissed" | "auto_dismissed" | "fixed"} state
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {string | null} fixedAt
 * @property {"critical" | "high" | "medium" | "low"} severity
 * @property {string} ecosystem
 * @property {string} package
 * @property {string} manifest repository-relative path; '' when GitHub names none
 * @property {"runtime" | "development" | "unknown"} scope
 * @property {"direct" | "transitive" | "unknown"} relationship
 * @property {string} ghsa
 * @property {string | null} cve
 * @property {{version:string,score:number} | null} [cvss]
 * @property {string} range the advisory's affected range, e.g. `>= 2.0.0, < 2.4.3`
 * @property {string | null} patched the first patched version of that range
 * @property {string} url
 * @property {string} advisoryUrl
 */

/**
 * An open dependency update pull request (Dependabot, Renovate) the connector found.
 * @typedef {object} Pull
 * @property {number} number
 * @property {string} url
 * @property {string} package
 * @property {string} ecosystem
 * @property {string | null} target
 * @property {string} headSha
 * @property {string[]} manifests files the pull request changes; [] when uncertain
 */

/**
 * A successful `github.dependabot-alerts` answer.
 * @typedef {object} Snapshot
 * @property {true} ok
 * @property {string} connectionId
 * @property {string} repo
 * @property {string} repoId
 * @property {string} defaultBranch
 * @property {string} revision remote immutable commit of the default branch
 * @property {Alert[]} alerts
 * @property {Pull[]} pulls
 */

/**
 * @typedef {object} Match
 * @property {number} number pull request number
 * @property {boolean} verified compatible target and corroborated files; else needs confirmation
 */

/**
 * The recommendation for one open alert.
 * @typedef {object} Assessment
 * @property {"bump" | "migration" | "decision"} approach
 * @property {string} reason
 * @property {string | null} installed the resolved version at the revision, never the range
 * @property {string | null} source the file behind `installed`
 * @property {string | null} target a release outside every known affected range, checked
 *   against the supported constraints; null when that cannot be shown
 * @property {string[]} files repository-relative files the change may touch
 * @property {Match[]} matches
 */

/** @typedef {{ major: number, minor: number, patch: number, pre: (string | number)[] }} Version */
/** @typedef {{ op: "<" | "<=" | ">" | ">=" | "=", v: Version }} Comparator */
/** @typedef {Comparator[][]} Range alternatives of conjunctions; an empty conjunction admits all */
/** @typedef {Record<string, unknown>} Json */
/**
 * @typedef {object} Loaded
 * @property {true} ok
 * @property {string} pkgPath
 * @property {string} lockPath
 * @property {string} lockName
 * @property {Json} pkg
 * @property {Record<string, Json>} packages
 */
/** @typedef {Loaded | { ok: false, reason: string }} Dir */
/**
 * An assessment before matching: `verify` checks a pull request for a bump, `dir` is the
 * alert manifest's directory (null when the manifest is unknown or unsafe).
 * @typedef {Omit<Assessment, "matches"> & { verify: ((pull: Pull) => Promise<boolean>) | null, dir: string | null }} Evaluation
 */

const GIT_TIMEOUT_MS = 15_000;
const MAX_MANIFEST_BYTES = 1 << 20;
const MAX_LOCK_BYTES = 64 << 20;
const REVISION = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const OBJECT_ID = REVISION;
const SEGMENT = /^[A-Za-z0-9_@+.][A-Za-z0-9._@+-]*$/;
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const ECOSYSTEM_LABEL = /^[A-Za-z0-9_-]{1,32}$/;
const LOCKS = ["npm-shrinkwrap.json", "package-lock.json"];
const OTHER_LOCKS = ["yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"];
const MANIFESTS = new Set(["package.json", ...LOCKS]);
/** @type {readonly ("dependencies" | "devDependencies" | "optionalDependencies" | "peerDependencies")[]} */
const SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
/** Where installed packages record what they need; devDependencies of packages are not installed. */
const NEEDS = ["dependencies", "optionalDependencies", "peerDependencies"];
const VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const PARTIAL = /^v?(\*|[xX]|0|[1-9]\d*)(?:\.(\*|[xX]|0|[1-9]\d*)(?:\.(\*|[xX]|0|[1-9]\d*))?)?$/;
const SIMPLE_SPEC = /^(\^|~|=)?v?\d+\.\d+\.\d+$/;

/**
 * Assesses every open alert of a snapshot against the project's checkout at
 * `snapshot.revision`. Never throws for bad evidence: each alert gets its own reason.
 * @param {Project} project
 * @param {Snapshot} snapshot
 * @returns {Promise<Map<number, Assessment>>}
 */
export async function assess(project, snapshot) {
  /** @type {Map<number, Assessment>} */
  const result = new Map();
  const open = snapshot.alerts.filter((alert) => alert.state === "open");
  if (open.length === 0) return result;
  const revision = snapshot.revision;
  const stale = open.some((alert) => ecosystemOf(alert.ecosystem) === "npm")
    ? await revisionProblem(project.repoPath, revision)
    : null;
  /** @type {Map<string, Promise<Dir>>} */
  const dirs = new Map();
  /** @param {string} dir @param {string} [sha] */
  const load = (dir, sha = revision) => {
    const key = `${sha}:${dir}`;
    let pending = dirs.get(key);
    if (!pending) {
      pending = loadDir(project.repoPath, sha, dir);
      dirs.set(key, pending);
    }
    return pending;
  };
  for (const alert of open) {
    const evaluation = await evaluate(alert, snapshot.alerts, stale, load);
    const { verify, dir, ...assessment } = evaluation;
    result.set(alert.number, {
      ...assessment,
      matches: await matchPulls(alert, dir, snapshot.pulls, verify),
    });
  }
  return result;
}

// --- Pull requests --------------------------------------------------------------------------

/**
 * The open update pull requests for the alert's package in the alert's directory, by number.
 * A pull request that names its files and touches none in that directory belongs elsewhere.
 * @param {Alert} alert
 * @param {string | null} dir the alert manifest's directory; null when unknown
 * @param {Pull[]} pulls
 * @param {Evaluation["verify"]} verify
 * @returns {Promise<Match[]>}
 */
async function matchPulls(alert, dir, pulls, verify) {
  const ecosystem = ecosystemOf(alert.ecosystem);
  /** @type {Match[]} */
  const matches = [];
  const seen = new Set();
  for (const pull of pulls) {
    if (!Number.isSafeInteger(pull.number) || pull.number <= 0 || seen.has(pull.number)) continue;
    if (pull.package !== alert.package || ecosystemOf(pull.ecosystem) !== ecosystem) continue;
    const manifests = Array.isArray(pull.manifests) ? pull.manifests : [];
    if (dir !== null && manifests.length > 0 && !manifests.some((file) => dirOf(file) === dir)) {
      continue;
    }
    seen.add(pull.number);
    matches.push({ number: pull.number, verified: verify !== null && (await verify(pull)) });
  }
  return matches.sort((a, b) => a.number - b.number);
}

// --- Assessment -----------------------------------------------------------------------------

/**
 * @param {Alert} alert
 * @param {Alert[]} all every alert of the snapshot, in any state
 * @param {string | null} stale why the revision cannot be read, or null
 * @param {(dir: string, sha?: string) => Promise<Dir>} load
 * @returns {Promise<Evaluation>}
 */
async function evaluate(alert, all, stale, load) {
  const manifest = typeof alert.manifest === "string" ? alert.manifest : "";
  const safe = manifest !== "" && isPlainPath(manifest);
  const dir = safe ? dirOf(manifest) : null;
  /**
   * @param {string} reason
   * @param {Partial<Omit<Evaluation, "approach" | "reason">>} [rest]
   * @returns {Evaluation}
   */
  const decide = (reason, rest = {}) => ({
    approach: "decision",
    reason,
    installed: null,
    source: null,
    target: null,
    files: [],
    verify: null,
    dir,
    ...rest,
  });

  const ecosystem = ecosystemOf(alert.ecosystem);
  if (ecosystem !== "npm") {
    const label = ECOSYSTEM_LABEL.test(alert.ecosystem) ? alert.ecosystem : "this ecosystem";
    return decide(
      `Dependencies in ${label} are not assessed: only npm with a package-lock.json is supported. Check the vulnerability on GitHub.`,
    );
  }
  const name = alert.package;
  if (typeof name !== "string" || name.length > 214 || !NPM_NAME.test(name)) {
    return decide("The package name is not a plain npm name.");
  }
  if (manifest === "") return decide("GitHub names no manifest for this dependency.");
  if (!safe || dir === null) return decide("The manifest is not a plain repository path.");
  const base = baseOf(manifest);
  if (!MANIFESTS.has(base)) {
    return decide(`${manifest} is not supported: only package.json with package-lock.json.`);
  }
  if (stale) return decide(stale);
  const range = parseAdvisoryRange(alert.range);
  if (!range)
    return decide(`The affected range of ${alert.ghsa || "the advisory"} cannot be read.`);

  const loaded = await load(dir);
  if (!loaded.ok) return decide(loaded.reason);
  const { pkgPath, lockPath, lockName, pkg, packages } = loaded;
  if (base !== "package.json" && base !== lockName) {
    return decide(`GitHub reports ${manifest}, but npm resolves from ${lockPath}.`, {
      files: [lockPath],
    });
  }

  const sections = SECTIONS.filter((section) => Object.hasOwn(record(pkg[section]), name));
  if (bundles(pkg, name)) {
    return decide(`${name} is bundled by ${pkgPath}; bundled copies are not assessed.`);
  }
  if (mentions(pkg.overrides, name)) {
    return decide(`${pkgPath} overrides ${name}; the override decides the resolution.`);
  }
  const members = Object.entries(packages)
    .filter(([key, entry]) => key !== "" && !key.includes("node_modules/") && !entry.link)
    .filter(([, entry]) => SECTIONS.some((s) => Object.hasOwn(record(entry[s]), name)))
    .map(([key]) => key);
  if (members.length > 0) {
    return decide(
      `${name} is declared by workspace ${plural(members.length, "package")} ${members.join(", ")}; workspace resolution is not assessed.`,
    );
  }

  /** @type {{ key: string, version: Version }[]} */
  const copies = [];
  for (const key of copiesOf(packages, name)) {
    const entry = record(packages[key]);
    const version = parseVersion(entry.version);
    if (entry.link || !version) {
      return decide(`${lockPath} records ${key} without a plain version.`, { files: [lockPath] });
    }
    copies.push({ key, version });
  }
  const vulnerable = copies.filter((copy) => satisfies(range, copy.version));
  if (vulnerable.some(({ key }) => !namedCopy(key, name))) {
    return decide(
      `${lockPath} also installs an affected copy of ${name} under an alias. Plan the update for every name.`,
      { source: lockPath },
    );
  }
  if (vulnerable.length === 0) {
    return decide(
      `No copy of ${name} in ${lockPath} at the revision is in the affected range; the project may await a GitHub rescan.`,
      { source: lockPath, installed: rootVersion(copies, name) },
    );
  }

  const relevant = all.filter(
    (other) =>
      ecosystemOf(other.ecosystem) === "npm" &&
      other.package === name &&
      typeof other.manifest === "string" &&
      isPlainPath(other.manifest) &&
      dirOf(other.manifest) === dir,
  );
  /** @type {Range[]} */
  const ranges = [];
  for (const other of relevant) {
    const parsed = parseAdvisoryRange(other.range);
    if (!parsed) {
      return decide(`The affected range of ${other.cve ?? other.ghsa} for ${name} cannot be read.`);
    }
    ranges.push(parsed);
  }
  const patched = alert.patched === null ? null : parseVersion(alert.patched);
  /** Known releases outside every affected range of this package here, oldest first. */
  const clean = uniqueVersions(relevant.map((other) => other.patched))
    .filter((version) => stable(version) && !ranges.some((r) => satisfies(r, version)))
    .sort(compare);

  const declared = sections.length > 0;
  if (alert.relationship === "direct" && !declared) {
    return decide(
      `GitHub reports a direct dependency, but ${pkgPath} at the revision does not declare ${name}.`,
      { source: lockPath, installed: rootVersion(copies, name) },
    );
  }
  if (alert.relationship === "transitive" && declared) {
    return decide(
      `GitHub reports a transitive dependency, but ${pkgPath} at the revision declares ${name}.`,
      { source: lockPath, installed: rootVersion(copies, name) },
    );
  }
  if (!declared) {
    return transitive({
      name,
      alert,
      packages,
      pkgPath,
      lockPath,
      vulnerable,
      patched,
      clean,
      decide,
      dir,
    });
  }

  // A direct dependency of the project.
  // Unsupported specifications can be authenticated URLs. Never put them into a reason,
  // even a truncated one: reasons are stored in the snapshot and returned to the UI.
  const specs = new Set(sections.map((section) => record(pkg[section])[name]));
  if (specs.size > 1) {
    return decide(`${pkgPath} declares ${name} with conflicting constraints.`, {
      files: [pkgPath],
    });
  }
  const [spec] = specs;
  const constraint = typeof spec === "string" ? parseSpec(spec) : null;
  if (!constraint || typeof spec !== "string") {
    return decide(`The constraint for ${name} in ${pkgPath} is not a plain semver range.`, {
      files: [pkgPath],
    });
  }
  const root = record(packages[""]);
  if (SECTIONS.some((section) => record(root[section])[name] !== record(pkg[section])[name])) {
    return decide(`${lockPath} is out of sync with ${pkgPath} for ${name}.`, {
      files: [pkgPath, lockPath],
    });
  }
  const rootKey = `node_modules/${name}`;
  const entry = record(packages[rootKey]);
  const installed = copies.find((copy) => copy.key === rootKey)?.version ?? null;
  if (!installed) {
    return decide(`${lockPath} installs no top-level ${name} for ${pkgPath}.`, {
      files: [lockPath],
    });
  }
  const evidence = { installed: format(installed), source: lockPath };
  if (!registryCopy(entry, name)) {
    return decide(
      `${lockPath} installs ${name} from an alias, bundle, link or non-registry source.`,
      evidence,
    );
  }
  if (!stable(installed)) {
    return decide(`The installed ${name} ${format(installed)} is a prerelease.`, evidence);
  }
  if (!satisfies(constraint, installed)) {
    return decide(
      `The installed ${name} ${format(installed)} does not satisfy ${spec} in ${pkgPath}; the lockfile is stale.`,
      { ...evidence, files: [pkgPath, lockPath] },
    );
  }
  const files = [pkgPath, lockPath];
  const nested = vulnerable.filter((copy) => copy.key !== rootKey);
  if (nested.length > 0) {
    const parents = unique(nested.map((copy) => owner(copy.key)));
    return {
      approach: "migration",
      reason: `Copies of ${name} under ${parents.join(", ")} are in the affected range as well; they need parent updates.`,
      ...evidence,
      target: null,
      files,
      verify: null,
      dir,
    };
  }
  if (sections.includes("peerDependencies")) {
    return {
      approach: "migration",
      reason: `${pkgPath} declares ${name} as a peer dependency; changing it changes what the package promises its users.`,
      ...evidence,
      target: null,
      files,
      verify: null,
      dir,
    };
  }
  if (patched === null) {
    return decide(
      alert.patched === null
        ? `GitHub lists no patched version of ${name} for this advisory.`
        : `The patched version of ${name} cannot be read.`,
      evidence,
    );
  }
  const ahead = clean.filter((version) => compare(version, installed) > 0);
  if (ahead.length === 0) {
    return decide(
      `No known release of ${name} is outside every affected range in ${lockPath}; a patch alone is not shown to be safe.`,
      evidence,
    );
  }
  const compatible = ahead.find((version) => sameLine(installed, version));
  const target = compatible ?? /** @type {Version} */ (ahead[0]);
  const blockers = blockersOf(packages, rootKey, name, target, "");
  if (blockers.unknown.length > 0) {
    return {
      approach: "migration",
      reason: `Compatibility of ${name} ${format(target)} is ambiguous: ${blockers.unknown.join(", ")} ${blockers.unknown.length === 1 ? "has" : "have"} an unsupported constraint.`,
      ...evidence,
      target: null,
      files,
      verify: null,
      dir,
    };
  }
  if (blockers.peers.length > 0 || blockers.needs.length > 0) {
    const peer = blockers.peers.length > 0;
    return {
      approach: "migration",
      reason: `${peer ? "Peer conflict" : "Parent constraint"}: ${[...blockers.peers, ...blockers.needs].join(", ")} ${peer ? "excludes" : "would keep an affected copy instead of"} ${name} ${format(target)}.`,
      ...evidence,
      target: null,
      files,
      verify: null,
      dir,
    };
  }
  if (!compatible) {
    return {
      approach: "migration",
      reason: `The nearest release of ${name} outside the affected ranges, ${format(target)}, is a ${installed.major === 0 && target.major === 0 ? "pre-1.0 breaking" : "major"} change from ${format(installed)}.`,
      ...evidence,
      target: format(target),
      files,
      verify: null,
      dir,
    };
  }
  /**
   * Whether a version is as safe and compatible as the target.
   * @param {Version} version
   */
  const clears = (version) =>
    stable(version) &&
    compare(version, installed) > 0 &&
    sameLine(installed, version) &&
    !ranges.some((r) => satisfies(r, version)) &&
    isClear(blockersOf(packages, rootKey, name, version, ""));
  const allowed = new Set(files);
  const admits = satisfies(constraint, target);
  const rewritten = admits ? spec : rewriteSpec(spec, target);
  if (rewritten === null) {
    return decide(
      `The constraint ${spec} in ${pkgPath} excludes ${name} ${format(target)} and is not a simple range to rewrite.`,
      { ...evidence, files },
    );
  }
  const needed = admits ? [lockPath] : files;
  return {
    approach: "bump",
    reason: admits
      ? `Bump ${name} ${format(installed)} → ${format(target)} in ${lockPath}; ${spec} in ${pkgPath} already admits it.`
      : `Bump ${name} ${format(installed)} → ${format(target)}: change ${spec} to ${rewritten} in ${pkgPath} and update ${lockPath}.`,
    ...evidence,
    target: format(target),
    files: needed,
    verify: async (pull) => {
      const manifests = Array.isArray(pull.manifests) ? pull.manifests : [];
      if (manifests.length === 0 || !manifests.every((file) => allowed.has(file))) return false;
      if (!needed.every((file) => manifests.includes(file))) return false;
      const version = parseVersion(pull.target);
      if (!version || !clears(version) || !REVISION.test(pull.headSha)) return false;
      if (!satisfies(constraint, version) && !manifests.includes(pkgPath)) return false;
      // The title and changed filenames only identify candidates. Check what npm actually
      // resolves at this immutable PR head. Missing local objects need human confirmation.
      const head = await load(dir, pull.headSha);
      if (
        !head.ok ||
        head.lockPath !== lockPath ||
        bundles(head.pkg, name) ||
        mentions(head.pkg.overrides, name)
      )
        return false;
      const after = head.packages[rootKey];
      if (!after || !registryCopy(after, name) || after.version !== format(version)) return false;
      const locked = record(head.packages[""]);
      for (const section of SECTIONS) {
        const next = record(head.pkg[section])[name];
        if (next !== record(locked[section])[name]) return false;
        if (!sections.includes(section)) {
          if (next !== undefined) return false;
          continue;
        }
        const range = typeof next === "string" ? parseSpec(next) : null;
        if (!range || !satisfies(range, version)) return false;
      }
      for (const key of copiesOf(head.packages, name)) {
        const copy = head.packages[key];
        if (!copy || !registryCopy(copy, name)) return false;
        const resolved = parseVersion(copy.version);
        if (!resolved || ranges.some((r) => satisfies(r, resolved))) return false;
      }
      return isClear(blockersOf(head.packages, rootKey, name, version, ""));
    },
    dir,
  };
}

/**
 * A dependency the project does not declare itself: reaching a patched release is a matter of
 * its parents, so it is planned, never bumped directly.
 * @param {object} input
 * @param {string} input.name
 * @param {Alert} input.alert
 * @param {Record<string, Json>} input.packages
 * @param {string} input.pkgPath
 * @param {string} input.lockPath
 * @param {{ key: string, version: Version }[]} input.vulnerable
 * @param {Version | null} input.patched
 * @param {Version[]} input.clean
 * @param {(reason: string, rest?: Partial<Omit<Evaluation, "approach" | "reason">>) => Evaluation} input.decide
 * @param {string} input.dir
 * @returns {Evaluation}
 */
function transitive({
  name,
  alert,
  packages,
  pkgPath,
  lockPath,
  vulnerable,
  patched,
  clean,
  decide,
  dir,
}) {
  const versions = unique(vulnerable.map((copy) => format(copy.version)));
  const evidence = {
    installed: versions.length === 1 ? (versions[0] ?? null) : null,
    source: lockPath,
  };
  const which =
    versions.length === 1 ? `${name} ${versions[0]}` : `${name} (${versions.join(", ")})`;
  const parents = unique(
    vulnerable.flatMap((copy) =>
      dependentsOf(packages, copy.key, name).map((dependent) => label(dependent.key)),
    ),
  );
  if (parents.length === 0) {
    return decide(
      `No package in ${lockPath} depends on the affected ${which}; the dependency path is unclear.`,
      evidence,
    );
  }
  if (patched === null) {
    return decide(
      alert.patched === null
        ? `GitHub lists no patched version of ${name} for this advisory.`
        : `The patched version of ${name} cannot be read.`,
      evidence,
    );
  }
  const highest = vulnerable
    .map((copy) => copy.version)
    .sort(compare)
    .at(-1);
  const target = clean.find((version) => highest !== undefined && compare(version, highest) > 0);
  const through = `${which} comes in through ${parents.join(", ")}`;
  if (
    target &&
    vulnerable.every((copy) => isClear(blockersOf(packages, copy.key, name, target, null)))
  ) {
    return {
      approach: "migration",
      reason: `Transitive: ${through}. Their constraints admit ${format(target)}, so a lockfile refresh may suffice; plan and prove it.`,
      ...evidence,
      target: format(target),
      files: [lockPath],
      verify: null,
      dir,
    };
  }
  return {
    approach: "migration",
    reason: `Transitive: ${through}; reaching a patched release needs a parent update.`,
    ...evidence,
    target: null,
    files: [pkgPath, lockPath],
    verify: null,
    dir,
  };
}

/**
 * What keeps `version` from replacing the copy at `key`: packages resolving `name` to that copy
 * whose constraint excludes the version, split into peers and plain needs, and constraints that
 * cannot be read. `skip` names a dependent whose constraint is checked elsewhere.
 * @param {Record<string, Json>} packages
 * @param {string} key
 * @param {string} name
 * @param {Version} version
 * @param {string | null} skip
 */
function blockersOf(packages, key, name, version, skip) {
  /** @type {{ peers: string[], needs: string[], unknown: string[] }} */
  const blockers = { peers: [], needs: [], unknown: [] };
  for (const dependent of dependentsOf(packages, key, name)) {
    if (dependent.key === skip) continue;
    const range = parseSpec(dependent.range);
    if (!range) blockers.unknown.push(label(dependent.key));
    else if (!satisfies(range, version)) {
      const text = `${label(dependent.key)} (${JSON.stringify(dependent.range)})`;
      (dependent.section === "peerDependencies" ? blockers.peers : blockers.needs).push(text);
    }
  }
  return blockers;
}

/** @param {{ peers: string[], needs: string[], unknown: string[] }} blockers */
function isClear(blockers) {
  return blockers.peers.length + blockers.needs.length + blockers.unknown.length === 0;
}

// --- Lockfile structure ---------------------------------------------------------------------

/** @param {Json} pkg @param {string} name */
function bundles(pkg, name) {
  const bundled = pkg.bundleDependencies ?? pkg.bundledDependencies;
  return bundled === true || (Array.isArray(bundled) && bundled.includes(name));
}

/** @param {Json} entry @param {string} name */
function registryCopy(entry, name) {
  const { resolved } = entry;
  return (
    !entry.link &&
    !entry.inBundle &&
    (entry.name === undefined || entry.name === name) &&
    (resolved === undefined || (typeof resolved === "string" && /^https?:\/\//.test(resolved)))
  );
}

/** @param {string} key @param {string} name */
function namedCopy(key, name) {
  return key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`);
}

/** An npm alias has the requested name in the path but the real package name in the entry.
 * @param {Record<string, Json>} packages
 * @param {string} name
 */
function copiesOf(packages, name) {
  return Object.keys(packages).filter(
    (key) =>
      namedCopy(key, name) || (key.includes("node_modules/") && packages[key]?.name === name),
  );
}

/**
 * The copy of `name` that node resolves from the package at `from`, like npm lays it out.
 * @param {Record<string, Json>} packages
 * @param {string} from
 * @param {string} name
 * @returns {string | null}
 */
function resolveFrom(packages, from, name) {
  let base = from;
  for (;;) {
    const key = base ? `${base}/node_modules/${name}` : `node_modules/${name}`;
    if (Object.hasOwn(packages, key)) return key;
    if (!base) return null;
    const at = base.lastIndexOf("node_modules/");
    base = at <= 0 ? "" : base.slice(0, at - 1);
  }
}

/**
 * The installed packages, the project included, that resolve `name` to the copy at `key`.
 * @param {Record<string, Json>} packages
 * @param {string} key
 * @param {string} name
 * @returns {{ key: string, section: string, range: string }[]}
 */
function dependentsOf(packages, key, name) {
  /** @type {{ key: string, section: string, range: string }[]} */
  const found = [];
  for (const [from, entry] of Object.entries(packages)) {
    if (from === key || entry.link) continue;
    for (const section of NEEDS) {
      const range = record(entry[section])[name];
      if (range === undefined) continue;
      if (resolveFrom(packages, from, name) !== key) continue;
      found.push({ key: from, section, range: typeof range === "string" ? range : "" });
    }
  }
  return found;
}

/**
 * The package a lockfile key belongs to: `node_modules/a/node_modules/b` → `a`.
 * @param {string} key
 */
function owner(key) {
  const at = key.lastIndexOf("node_modules/");
  return label(at <= 0 ? "" : key.slice(0, at - 1));
}

/**
 * A readable name for a lockfile key: the package name, or the project for the root.
 * @param {string} key
 */
function label(key) {
  if (key === "") return "the project";
  const at = key.lastIndexOf("node_modules/");
  return at === -1 ? key : key.slice(at + "node_modules/".length);
}

/**
 * @param {{ key: string, version: Version }[]} copies
 * @param {string} name
 */
function rootVersion(copies, name) {
  const root = copies.find((copy) => copy.key === `node_modules/${name}`);
  return root ? format(root.version) : null;
}

/**
 * Whether an npm `overrides` object mentions `name` anywhere, as a key or `name@range` key.
 * @param {unknown} value
 * @param {string} name
 * @returns {boolean}
 */
function mentions(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  for (const [key, inner] of Object.entries(value)) {
    if (key === name || key.startsWith(`${name}@`) || mentions(inner, name)) return true;
  }
  return false;
}

// --- Git ------------------------------------------------------------------------------------

/**
 * Runs a read-only git plumbing command. Replace refs, lazy fetches, optional locks, prompts and
 * an inherited GIT_DIR or config cannot change what it reads.
 * @param {string} cwd
 * @param {string[]} args
 * @param {number} maxBuffer
 * @returns {Promise<string>}
 */
function git(cwd, args, maxBuffer) {
  /** @type {NodeJS.ProcessEnv} */
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
  };
  if (process.env.HOME !== undefined) env.HOME = process.env.HOME;
  const options = [
    "--no-replace-objects",
    "--literal-pathspecs",
    "-c",
    "core.fsmonitor=false",
    "-C",
    cwd,
  ];
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...options, ...args],
      { env, timeout: GIT_TIMEOUT_MS, maxBuffer, encoding: "utf8", windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

/**
 * Why the revision cannot serve as evidence, or null when it is a commit of the checkout.
 * @param {string} repoPath
 * @param {string} revision
 * @returns {Promise<string | null>}
 */
async function revisionProblem(repoPath, revision) {
  if (typeof revision !== "string" || !REVISION.test(revision)) {
    return "GitHub returned no commit for the default branch; the evidence cannot be pinned.";
  }
  const short = revision.slice(0, 7);
  try {
    const type = await git(repoPath, ["cat-file", "-t", revision], 1024);
    if (type.trim() === "commit") return null;
  } catch {
    // git exits non-zero when the object is not in the local repository.
  }
  return `The default branch revision ${short} is not in the local checkout; fetch it to assess this dependency.`;
}

/**
 * The tree entries for exact paths at a revision.
 * @param {string} repoPath
 * @param {string} revision
 * @param {string[]} paths
 * @returns {Promise<Map<string, { mode: string, type: string, oid: string, size: number }>>}
 */
async function treeEntries(repoPath, revision, paths) {
  const out = await git(
    repoPath,
    ["ls-tree", "-l", "-z", "--full-tree", revision, "--", ...paths],
    1 << 20,
  );
  /** @type {Map<string, { mode: string, type: string, oid: string, size: number }>} */
  const entries = new Map();
  for (const line of out.split("\0")) {
    const tab = line.indexOf("\t");
    if (tab === -1) continue;
    const [mode = "", type = "", oid = "", size = ""] = line.slice(0, tab).split(/ +/);
    const path = line.slice(tab + 1);
    if (paths.includes(path)) entries.set(path, { mode, type, oid, size: Number(size) });
  }
  return entries;
}

/**
 * A JSON object from a regular file blob, or a reason.
 * @param {string} repoPath
 * @param {{ mode: string, type: string, oid: string, size: number }} entry
 * @param {string} path
 * @param {number} max
 * @returns {Promise<Json | string>}
 */
async function readJson(repoPath, entry, path, max) {
  if (entry.type !== "blob" || (entry.mode !== "100644" && entry.mode !== "100755")) {
    return `${path} at the revision is not a regular file.`;
  }
  if (!OBJECT_ID.test(entry.oid) || !Number.isSafeInteger(entry.size)) {
    return `${path} at the revision cannot be read.`;
  }
  if (entry.size > max) return `${path} at the revision is too large to assess.`;
  let text;
  try {
    text = await git(repoPath, ["cat-file", "blob", entry.oid], max + 1024);
  } catch {
    return `${path} at the revision cannot be read.`;
  }
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    // Falls through to the reason below.
  }
  return `${path} at the revision is not valid JSON.`;
}

/**
 * The package.json and npm lockfile of one directory at the revision.
 * @param {string} repoPath
 * @param {string} revision
 * @param {string} dir
 * @returns {Promise<Dir>}
 */
async function loadDir(repoPath, revision, dir) {
  /** @param {string} file */
  const at = (file) => (dir ? `${dir}/${file}` : file);
  const pkgPath = at("package.json");
  let found;
  try {
    found = await treeEntries(
      repoPath,
      revision,
      ["package.json", ...LOCKS, ...OTHER_LOCKS].map(at),
    );
  } catch {
    return {
      ok: false,
      reason: `The files in ${dir || "the repository root"} at the revision cannot be listed.`,
    };
  }
  const pkgEntry = found.get(pkgPath);
  if (!pkgEntry) return { ok: false, reason: `There is no ${pkgPath} at the revision.` };
  const others = OTHER_LOCKS.map(at).filter((file) => found.has(file));
  if (others.length > 0) {
    return {
      ok: false,
      reason: `${others.join(", ")} beside ${pkgPath} ${others.length === 1 ? "is" : "are"} not supported; only package-lock.json is assessed.`,
    };
  }
  const lockName = LOCKS.find((file) => found.has(at(file)));
  const lockEntry = lockName === undefined ? undefined : found.get(at(lockName));
  if (lockName === undefined || !lockEntry) {
    return {
      ok: false,
      reason: `There is no package-lock.json beside ${pkgPath}; the resolved version is unknown.`,
    };
  }
  const lockPath = at(lockName);
  const pkg = await readJson(repoPath, pkgEntry, pkgPath, MAX_MANIFEST_BYTES);
  if (typeof pkg === "string") return { ok: false, reason: pkg };
  const lock = await readJson(repoPath, lockEntry, lockPath, MAX_LOCK_BYTES);
  if (typeof lock === "string") return { ok: false, reason: lock };
  const packages = lock.packages;
  if ((lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3) || !isRecord(packages)) {
    return { ok: false, reason: `${lockPath} is not lockfile version 2 or 3.` };
  }
  if (!Object.values(packages).every(isRecord)) {
    return { ok: false, reason: `${lockPath} has an unreadable package entry.` };
  }
  return {
    ok: true,
    pkgPath,
    lockPath,
    lockName,
    pkg,
    packages: /** @type {Record<string, Json>} */ (packages),
  };
}

// --- Paths ----------------------------------------------------------------------------------

/**
 * A relative path of plain segments: no absolute paths, `.`/`..`, backslashes, colons,
 * glob characters, control characters or option-like segments.
 * @param {string} path
 */
function isPlainPath(path) {
  if (path.length === 0 || path.length > 512) return false;
  const segments = path.split("/");
  return (
    segments.length <= 32 &&
    segments.every((segment) => segment !== "." && segment !== ".." && SEGMENT.test(segment))
  );
}

/** @param {string} path */
function dirOf(path) {
  const at = path.lastIndexOf("/");
  return at === -1 ? "" : path.slice(0, at);
}

/** @param {string} path */
function baseOf(path) {
  return path.slice(path.lastIndexOf("/") + 1);
}

// --- Versions -------------------------------------------------------------------------------

/**
 * GitHub's ecosystem names and Dependabot's branch names for the same ecosystem.
 * @param {unknown} value
 */
function ecosystemOf(value) {
  const name = typeof value === "string" ? value.toLowerCase() : "";
  return name === "npm_and_yarn" ? "npm" : name;
}

/**
 * @param {unknown} text
 * @returns {Version | null}
 */
function parseVersion(text) {
  if (typeof text !== "string" || text.length > 256) return null;
  const match = VERSION.exec(text);
  if (!match) return null;
  const [major, minor, patch] = [match[1], match[2], match[3]].map(Number);
  if (
    major === undefined ||
    minor === undefined ||
    patch === undefined ||
    ![major, minor, patch].every(Number.isSafeInteger)
  ) {
    return null;
  }
  const pre = match[4]
    ? match[4].split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : [];
  return { major, minor, patch, pre };
}

/** @param {Version} v */
function format(v) {
  const core = `${v.major}.${v.minor}.${v.patch}`;
  return v.pre.length > 0 ? `${core}-${v.pre.join(".")}` : core;
}

/** @param {Version} v */
function stable(v) {
  return v.pre.length === 0;
}

/**
 * Semver precedence.
 * @param {Version} a
 * @param {Version} b
 */
function compare(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.pre.length === 0 || b.pre.length === 0) return b.pre.length - a.pre.length;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * Whether `to` is reachable from `from` without a breaking change: the same major from 1.0.0,
 * the same minor in 0.x, and never within 0.0.x.
 * @param {Version} from
 * @param {Version} to
 */
function sameLine(from, to) {
  if (from.major !== to.major) return false;
  if (from.major > 0) return true;
  return from.minor === to.minor && from.minor > 0;
}

/**
 * @param {Range} range
 * @param {Version} v
 */
function satisfies(range, v) {
  return range.some((set) =>
    set.every(({ op, v: bound }) => {
      const order = compare(v, bound);
      switch (op) {
        case "<":
          return order < 0;
        case "<=":
          return order <= 0;
        case ">":
          return order > 0;
        case ">=":
          return order >= 0;
        default:
          return order === 0;
      }
    }),
  );
}

/**
 * GitHub's vulnerable version range: comparators joined by commas, e.g. `>= 2.0.0, < 2.4.3`.
 * @param {unknown} text
 * @returns {Range | null}
 */
function parseAdvisoryRange(text) {
  if (typeof text !== "string" || text.trim() === "" || text.length > 512) return null;
  /** @type {Range} */
  const range = [];
  for (const alternative of text.split("||")) {
    /** @type {Comparator[]} */
    const set = [];
    for (const part of alternative.split(",")) {
      const match = /^\s*(<=|>=|<|>|=)?\s*(\S+)\s*$/.exec(part);
      const v = match ? parseVersion(match[2]) : null;
      if (!match || !v) return null;
      set.push({ op: /** @type {Comparator["op"]} */ (match[1] ?? "="), v });
    }
    range.push(set);
  }
  return range;
}

/**
 * An npm semver range from package.json or a lockfile without prerelease parts: exact
 * versions, `^`, `~`, x-ranges, comparators, hyphen ranges and `||`. Tags, URLs, git, file,
 * alias and workspace specifiers return null.
 * @param {string} text
 * @returns {Range | null}
 */
function parseSpec(text) {
  if (typeof text !== "string" || text.length > 256) return null;
  /** @type {Range} */
  const range = [];
  for (const raw of text.split("||")) {
    const alternative = raw.trim();
    /** @type {Comparator[]} */
    const set = [];
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(alternative);
    if (hyphen) {
      const low = expand(">=", hyphen[1] ?? "");
      const high = expand("<=", hyphen[2] ?? "");
      if (!low || !high) return null;
      set.push(...low, ...high);
    } else {
      const tokens = alternative
        .replace(/(<=|>=|<|>|=|~>|~|\^)\s+/g, "$1")
        .split(/\s+/)
        .filter(Boolean);
      for (const token of tokens.length > 0 ? tokens : ["*"]) {
        const match = /^(<=|>=|<|>|=|~>|~|\^)?(.+)$/.exec(token);
        const comparators = match ? expand(match[1] ?? "", match[2] ?? "") : null;
        if (!comparators) return null;
        set.push(...comparators);
      }
    }
    range.push(set);
  }
  return range;
}

/**
 * The comparators for one operator and a possibly partial version.
 * @param {string} op
 * @param {string} text
 * @returns {Comparator[] | null}
 */
function expand(op, text) {
  const match = PARTIAL.exec(text);
  if (!match) return null;
  /** @param {string | undefined} part */
  const num = (part) => (part === undefined || /^[*xX]$/.test(part) ? null : Number(part));
  const major = num(match[1]);
  const minor = major === null ? null : num(match[2]);
  const patch = minor === null ? null : num(match[3]);
  if ([major, minor, patch].some((n) => n !== null && !Number.isSafeInteger(n))) return null;
  /** @type {(a: number, b: number, c: number) => Version} */
  const v = (a, b, c) => ({ major: a, minor: b, patch: c, pre: [] });
  if (major === null) return op === "<" || op === ">" ? null : [];
  if (minor === null) {
    const low = v(major, 0, 0);
    const high = v(major + 1, 0, 0);
    if (op === ">=") return [{ op: ">=", v: low }];
    if (op === ">") return [{ op: ">=", v: high }];
    if (op === "<") return [{ op: "<", v: low }];
    if (op === "<=") return [{ op: "<", v: high }];
    return [
      { op: ">=", v: low },
      { op: "<", v: high },
    ];
  }
  if (patch === null) {
    const low = v(major, minor, 0);
    const high = v(major, minor + 1, 0);
    if (op === ">=") return [{ op: ">=", v: low }];
    if (op === ">") return [{ op: ">=", v: high }];
    if (op === "<") return [{ op: "<", v: low }];
    if (op === "<=") return [{ op: "<", v: high }];
    if (op === "^") {
      const top = major > 0 ? v(major + 1, 0, 0) : v(0, minor + 1, 0);
      return [
        { op: ">=", v: low },
        { op: "<", v: top },
      ];
    }
    return [
      { op: ">=", v: low },
      { op: "<", v: high },
    ];
  }
  const exact = v(major, minor, patch);
  if (op === "" || op === "=") return [{ op: "=", v: exact }];
  if (op === "^") {
    const top =
      major > 0 ? v(major + 1, 0, 0) : minor > 0 ? v(0, minor + 1, 0) : v(0, 0, patch + 1);
    return [
      { op: ">=", v: exact },
      { op: "<", v: top },
    ];
  }
  if (op === "~" || op === "~>")
    return [
      { op: ">=", v: exact },
      { op: "<", v: v(major, minor + 1, 0) },
    ];
  return [{ op: /** @type {Comparator["op"]} */ (op), v: exact }];
}

/**
 * `^2.4.0` → `^2.4.3` for a target; null for anything but a single plain version.
 * @param {string} spec
 * @param {Version} target
 */
function rewriteSpec(spec, target) {
  const match = SIMPLE_SPEC.exec(spec.trim());
  return match ? `${match[1] ?? ""}${format(target)}` : null;
}

// --- Small helpers --------------------------------------------------------------------------

/**
 * @param {unknown} value
 * @returns {value is Json}
 */
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {Json}
 */
function record(value) {
  return isRecord(value) ? value : {};
}

/** @param {(string | null)[]} texts */
function uniqueVersions(texts) {
  /** @type {Map<string, Version>} */
  const versions = new Map();
  for (const text of texts) {
    const version = parseVersion(text);
    if (version) versions.set(format(version), version);
  }
  return [...versions.values()];
}

/**
 * @template T
 * @param {T[]} items
 */
function unique(items) {
  return [...new Set(items)];
}

/**
 * @param {number} count
 * @param {string} word
 */
function plural(count, word) {
  return count === 1 ? word : `${word}s`;
}
