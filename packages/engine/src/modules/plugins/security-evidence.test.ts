import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { CORE_PLUGIN_DIR, gitIn } from "../tasks/test-helpers.ts";

const EVIDENCE = join(dirname(CORE_PLUGIN_DIR), "github-security", "evidence.mjs");

interface Alert {
  number: number;
  state: "open" | "dismissed" | "auto_dismissed" | "fixed";
  createdAt: string;
  updatedAt: string;
  fixedAt: string | null;
  severity: "critical" | "high" | "medium" | "low";
  ecosystem: string;
  package: string;
  manifest: string;
  scope: "runtime" | "development" | "unknown";
  relationship: "direct" | "transitive" | "unknown";
  ghsa: string;
  cve: string | null;
  range: string;
  patched: string | null;
  url: string;
  advisoryUrl: string;
}
interface Pull {
  number: number;
  url: string;
  package: string;
  ecosystem: string;
  target: string | null;
  headSha: string;
  manifests: string[];
}
interface Snapshot {
  ok: true;
  connectionId: string;
  repo: string;
  repoId: string;
  defaultBranch: string;
  revision: string;
  alerts: Alert[];
  pulls: Pull[];
}
interface Assessment {
  approach: "bump" | "migration" | "decision";
  reason: string;
  installed: string | null;
  source: string | null;
  target: string | null;
  files: string[];
  matches: { number: number; verified: boolean }[];
}
interface Project {
  id: string;
  name: string;
  repoPath: string;
  defaultBranch: string;
  harness: string;
  settings: Readonly<Record<string, unknown>>;
  createdAt: string;
}
/** The parts of `plugins/github-security/evidence.mjs` the tests drive. */
interface Evidence {
  assess(project: Project, snapshot: Snapshot): Promise<Map<number, Assessment>>;
}

let evidence: Evidence;

beforeAll(async () => {
  // The plugin is plain JavaScript outside this package, which does not check JS: a static
  // import would have no types, so the module is loaded at runtime and typed by `Evidence`.
  evidence = (await import(pathToFileURL(EVIDENCE).href)) as Evidence;
});

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Files = Record<string, unknown>;

function scratch(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "fctry-security-")));
  roots.push(root);
  return root;
}

function write(base: string, files: Files): void {
  for (const [path, content] of Object.entries(files)) {
    const file = join(base, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`,
    );
  }
}

/** A real git repository with one commit of `files`; `commit` adds another. */
function repository(files: Files) {
  const root = scratch();
  const path = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", path]);
  gitIn(path, "config", "user.email", "test@example.com");
  gitIn(path, "config", "user.name", "Test");
  const commit = (next: Files): string => {
    write(path, next);
    gitIn(path, "add", "-A");
    gitIn(path, "commit", "-q", "--allow-empty", "-m", "change");
    return gitIn(path, "rev-parse", "HEAD");
  };
  return { root, path, revision: commit(files), commit };
}

type Sections = Partial<
  Record<
    "dependencies" | "devDependencies" | "optionalDependencies" | "peerDependencies",
    Record<string, string>
  >
>;

const registry = (name: string, version: string, extra: Record<string, unknown> = {}) => ({
  version,
  resolved: `https://registry.npmjs.org/${name}/-/${name.replace(/^@[^/]+\//, "")}-${version}.tgz`,
  integrity: "sha512-AAAA",
  ...extra,
});

/** package.json and a v3 package-lock.json in `dir` that agree with each other. */
function npm(
  dir: string,
  sections: Sections,
  packages: Record<string, Record<string, unknown>>,
  extra: {
    pkg?: Record<string, unknown>;
    root?: Record<string, unknown>;
    lockfileVersion?: number;
  } = {},
): Files {
  const at = (file: string) => (dir ? `${dir}/${file}` : file);
  return {
    [at("package.json")]: { name: "demo", version: "1.0.0", ...sections, ...extra.pkg },
    [at("package-lock.json")]: {
      name: "demo",
      version: "1.0.0",
      lockfileVersion: extra.lockfileVersion ?? 3,
      requires: true,
      packages: { "": { name: "demo", version: "1.0.0", ...sections, ...extra.root }, ...packages },
    },
  };
}

let numbers = 0;
const alert = (overrides: Partial<Alert> = {}): Alert => {
  const number = overrides.number ?? ++numbers;
  return {
    number,
    state: "open",
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    fixedAt: null,
    severity: "high",
    ecosystem: "npm",
    package: "example-lib",
    manifest: "package-lock.json",
    scope: "runtime",
    relationship: "direct",
    ghsa: "GHSA-aaaa-bbbb-cccc",
    cve: null,
    range: ">= 2.0.0, < 2.4.3",
    patched: "2.4.3",
    url: `https://github.com/acme/demo/security/dependabot/${String(number)}`,
    advisoryUrl: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc",
    ...overrides,
  };
};

const pull = (number: number, overrides: Partial<Pull> = {}): Pull => ({
  number,
  url: `https://github.com/acme/demo/pull/${String(number)}`,
  package: "example-lib",
  ecosystem: "npm",
  target: "2.4.3",
  headSha: "f".repeat(40),
  manifests: ["package.json", "package-lock.json"],
  ...overrides,
});

const project = (repoPath: string): Project => ({
  id: "demo",
  name: "Demo",
  repoPath,
  defaultBranch: "main",
  harness: "claude",
  settings: {},
  createdAt: "2026-11-01T00:00:00Z",
});

async function assess(repoPath: string, revision: string, alerts: Alert[], pulls: Pull[] = []) {
  return evidence.assess(project(repoPath), {
    ok: true,
    connectionId: "connection",
    repo: "acme/demo",
    repoId: "1",
    defaultBranch: "main",
    revision,
    alerts,
    pulls,
  });
}

function one(map: Map<number, Assessment>, number: number): Assessment {
  const found = map.get(number);
  if (!found) throw new Error(`no assessment for alert #${String(number)}`);
  return found;
}

const CARET = npm(
  "",
  { dependencies: { "example-lib": "^2.4.0" } },
  {
    "node_modules/example-lib": registry("example-lib", "2.4.0"),
  },
);

describe("assess for a direct npm dependency", () => {
  it("recommends a lockfile bump inside a caret constraint", async () => {
    const repo = repository(CARET);
    const result = await assess(repo.path, repo.revision, [alert({ number: 1 })]);
    expect(one(result, 1)).toEqual({
      approach: "bump",
      reason:
        "Bump example-lib 2.4.0 → 2.4.3 in package-lock.json; ^2.4.0 in package.json already admits it.",
      installed: "2.4.0",
      source: "package-lock.json",
      target: "2.4.3",
      files: ["package-lock.json"],
      matches: [],
    });
  });

  it("rewrites an exact pin and allows package.json as well", async () => {
    const repo = repository(
      npm(
        "",
        { dependencies: { "example-lib": "2.4.0" } },
        {
          "node_modules/example-lib": registry("example-lib", "2.4.0"),
        },
      ),
    );
    const result = one(
      await assess(repo.path, repo.revision, [alert({ number: 1, manifest: "package.json" })]),
      1,
    );
    expect(result.approach).toBe("bump");
    expect(result.reason).toContain("change 2.4.0 to 2.4.3 in package.json");
    expect(result.files).toEqual(["package.json", "package-lock.json"]);
  });

  it("reads the revision GitHub named, not the worktree or a later commit", async () => {
    const repo = repository(CARET);
    const fixed = repo.commit(
      npm(
        "",
        { dependencies: { "example-lib": "^2.4.0" } },
        {
          "node_modules/example-lib": registry("example-lib", "2.4.3"),
        },
      ),
    );
    // An uncommitted change and a newer HEAD must not count as evidence for the old revision.
    write(
      repo.path,
      npm(
        "",
        { dependencies: { "example-lib": "^2.4.0" } },
        {
          "node_modules/example-lib": registry("example-lib", "2.4.9"),
        },
      ),
    );
    const old = one(await assess(repo.path, repo.revision, [alert({ number: 1 })]), 1);
    expect(old).toMatchObject({ approach: "bump", installed: "2.4.0", target: "2.4.3" });
    const current = one(await assess(repo.path, fixed, [alert({ number: 1 })]), 1);
    expect(current.approach).toBe("decision");
    expect(current.installed).toBe("2.4.3");
    expect(current.reason).toContain("may await a GitHub rescan");
  });

  it("refuses a revision that is not a commit of the checkout", async () => {
    const repo = repository(CARET);
    const missing = one(await assess(repo.path, "f".repeat(40), [alert({ number: 1 })]), 1);
    expect(missing).toMatchObject({
      approach: "decision",
      installed: null,
      target: null,
      files: [],
    });
    expect(missing.reason).toContain("ffffff");
    expect(missing.reason).toContain("not in the local checkout");
    for (const revision of ["main", "HEAD", "--output=/tmp/x", ""]) {
      const refused = one(await assess(repo.path, revision, [alert({ number: 1 })]), 1);
      expect(refused.approach).toBe("decision");
      expect(refused.reason).toContain("no commit");
    }
    const tree = gitIn(repo.path, "rev-parse", `${repo.revision}^{tree}`);
    const notCommit = one(await assess(repo.path, tree, [alert({ number: 1 })]), 1);
    expect(notCommit.reason).toContain("not in the local checkout");
  });

  it("routes major and pre-1.0 breaking changes to a migration, bumps a 0.x patch", async () => {
    const repo = repository(
      npm(
        "",
        {
          dependencies: {
            "major-lib": "^1.8.4",
            "zero-lib": "^0.3.1",
            "zero-patch": "^0.3.1",
            tiny: "0.0.3",
          },
        },
        {
          "node_modules/major-lib": registry("major-lib", "1.8.4"),
          "node_modules/zero-lib": registry("zero-lib", "0.3.1"),
          "node_modules/zero-patch": registry("zero-patch", "0.3.1"),
          "node_modules/tiny": registry("tiny", "0.0.3"),
        },
      ),
    );
    const result = await assess(repo.path, repo.revision, [
      alert({ number: 1, package: "major-lib", range: "< 2.4.3", patched: "2.4.3" }),
      alert({ number: 2, package: "zero-lib", range: "< 0.4.0", patched: "0.4.0" }),
      alert({ number: 3, package: "zero-patch", range: "< 0.3.2", patched: "0.3.2" }),
      alert({ number: 4, package: "tiny", range: "< 0.0.4", patched: "0.0.4" }),
    ]);
    expect(one(result, 1)).toMatchObject({
      approach: "migration",
      installed: "1.8.4",
      target: "2.4.3",
    });
    expect(one(result, 1).reason).toContain("major change from 1.8.4");
    expect(one(result, 1).files).toEqual(["package.json", "package-lock.json"]);
    expect(one(result, 2)).toMatchObject({ approach: "migration", target: "0.4.0" });
    expect(one(result, 2).reason).toContain("pre-1.0 breaking");
    expect(one(result, 3)).toMatchObject({
      approach: "bump",
      target: "0.3.2",
      files: ["package-lock.json"],
    });
    expect(one(result, 4)).toMatchObject({ approach: "migration", target: "0.0.4" });
  });

  it("picks a target outside every affected range of the package, fixed alerts included", async () => {
    const repo = repository(
      npm(
        "",
        { dependencies: { "example-lib": "^2.4.0" } },
        {
          "node_modules/example-lib": registry("example-lib", "2.4.1"),
        },
      ),
    );
    const result = await assess(repo.path, repo.revision, [
      alert({ number: 1, range: ">= 2.0.0, < 2.4.3", patched: "2.4.3" }),
      alert({
        number: 2,
        range: ">= 2.4.0, < 2.5.1",
        patched: "2.5.1",
        ghsa: "GHSA-dddd-eeee-ffff",
      }),
      alert({
        number: 3,
        state: "fixed",
        fixedAt: "2026-10-01T00:00:00Z",
        range: ">= 2.5.0, < 2.5.4",
        patched: "2.5.4",
      }),
      // The same package in another manifest does not constrain this one.
      alert({
        number: 4,
        state: "dismissed",
        manifest: "web/package-lock.json",
        range: "< 9.0.0",
        patched: "9.0.0",
      }),
    ]);
    expect([...result.keys()].sort()).toEqual([1, 2]);
    for (const number of [1, 2]) {
      expect(one(result, number)).toMatchObject({
        approach: "bump",
        target: "2.5.4",
        files: ["package-lock.json"],
      });
    }
  });

  it("does not take the first patched release as safe when another advisory still covers it", async () => {
    const repo = repository(CARET);
    const result = await assess(repo.path, repo.revision, [
      alert({ number: 1, range: ">= 2.0.0, < 2.4.3", patched: "2.4.3" }),
      alert({ number: 2, range: ">= 2.4.0", patched: null }),
    ]);
    expect(one(result, 1).approach).toBe("decision");
    expect(one(result, 1).target).toBeNull();
    expect(one(result, 1).reason).toContain(
      "No known release of example-lib is outside every affected range",
    );
    expect(one(result, 2).reason).toContain("no patched version");
  });

  it("plans peer conflicts and parent constraints instead of bumping", async () => {
    const repo = repository({
      ...npm(
        "conflict",
        { dependencies: { "example-lib": "^2.4.0", "plugin-x": "^1.0.0" } },
        {
          "node_modules/example-lib": registry("example-lib", "2.4.0"),
          "node_modules/plugin-x": registry("plugin-x", "1.0.0", {
            peerDependencies: { "example-lib": "~2.4.0" },
          }),
        },
      ),
      ...npm(
        "parent",
        { dependencies: { "example-lib": "^2.4.0", needy: "^1.0.0" } },
        {
          "node_modules/example-lib": registry("example-lib", "2.4.0"),
          "node_modules/needy": registry("needy", "1.0.0", {
            dependencies: { "example-lib": "2.4.0" },
          }),
        },
      ),
      ...npm(
        "ok",
        { dependencies: { "example-lib": "^2.4.0", "plugin-x": "^1.0.0" } },
        {
          "node_modules/example-lib": registry("example-lib", "2.4.0"),
          "node_modules/plugin-x": registry("plugin-x", "1.0.0", {
            peerDependencies: { "example-lib": "^2.0.0" },
          }),
        },
      ),
      ...npm(
        "odd",
        { dependencies: { "example-lib": "^2.4.0", "plugin-x": "^1.0.0" } },
        {
          "node_modules/example-lib": registry("example-lib", "2.4.0"),
          "node_modules/plugin-x": registry("plugin-x", "1.0.0", {
            peerDependencies: { "example-lib": "latest" },
          }),
        },
      ),
    });
    const range = ">= 2.0.0, < 2.5.1";
    const result = await assess(repo.path, repo.revision, [
      alert({ number: 1, manifest: "conflict/package-lock.json", range, patched: "2.5.1" }),
      alert({ number: 2, manifest: "parent/package-lock.json", range, patched: "2.5.1" }),
      alert({ number: 3, manifest: "ok/package-lock.json", range, patched: "2.5.1" }),
      alert({ number: 4, manifest: "odd/package-lock.json", range, patched: "2.5.1" }),
    ]);
    expect(one(result, 1)).toMatchObject({
      approach: "migration",
      target: null,
      installed: "2.4.0",
    });
    expect(one(result, 1).reason).toContain("Peer conflict: plugin-x");
    expect(one(result, 2)).toMatchObject({ approach: "migration", target: null });
    expect(one(result, 2).reason).toContain("Parent constraint: needy");
    expect(one(result, 3)).toMatchObject({
      approach: "bump",
      target: "2.5.1",
      source: "ok/package-lock.json",
      files: ["ok/package-lock.json"],
    });
    expect(one(result, 4)).toMatchObject({ approach: "migration", target: null });
    expect(one(result, 4).reason).toContain("ambiguous");
  });

  it("plans parent updates for affected nested copies and peer declarations", async () => {
    const repo = repository({
      ...npm(
        "nested",
        { dependencies: { "example-lib": "^2.4.0", "old-parent": "^1.0.0" } },
        {
          "node_modules/example-lib": registry("example-lib", "2.4.5"),
          "node_modules/old-parent": registry("old-parent", "1.0.0", {
            dependencies: { "example-lib": "2.4.0" },
          }),
          "node_modules/old-parent/node_modules/example-lib": registry("example-lib", "2.4.0"),
        },
      ),
      ...npm(
        "peer",
        {
          peerDependencies: { "example-lib": "^2.4.0" },
          devDependencies: { "example-lib": "^2.4.0" },
        },
        {
          "node_modules/example-lib": registry("example-lib", "2.4.0", { dev: true }),
        },
      ),
    });
    const result = await assess(repo.path, repo.revision, [
      alert({ number: 1, manifest: "nested/package-lock.json" }),
      alert({ number: 2, manifest: "peer/package.json" }),
    ]);
    expect(one(result, 1)).toMatchObject({
      approach: "migration",
      installed: "2.4.5",
      target: null,
    });
    expect(one(result, 1).reason).toContain("under old-parent");
    expect(one(result, 2)).toMatchObject({ approach: "migration", installed: "2.4.0" });
    expect(one(result, 2).reason).toContain("peer dependency");
  });

  it("keeps the same package in several manifests apart", async () => {
    const repo = repository({
      ...CARET,
      ...npm(
        "web",
        { dependencies: { "example-lib": "2.4.2" } },
        {
          "node_modules/example-lib": registry("example-lib", "2.4.2"),
        },
      ),
    });
    const result = await assess(repo.path, repo.revision, [
      alert({ number: 1, manifest: "package-lock.json" }),
      alert({ number: 2, manifest: "web/package.json" }),
    ]);
    expect(one(result, 1)).toMatchObject({
      installed: "2.4.0",
      source: "package-lock.json",
      files: ["package-lock.json"],
    });
    expect(one(result, 2)).toMatchObject({
      approach: "bump",
      installed: "2.4.2",
      source: "web/package-lock.json",
      files: ["web/package.json", "web/package-lock.json"],
    });
  });
});

describe("assess for a transitive npm dependency", () => {
  it("plans a lockfile refresh or a parent update, never a direct bump", async () => {
    const repo = repository({
      ...npm(
        "refresh",
        { dependencies: { parent: "^1.0.0" } },
        {
          "node_modules/parent": registry("parent", "1.0.0", {
            dependencies: { "example-lib": "^2.4.0" },
          }),
          "node_modules/example-lib": registry("example-lib", "2.4.0"),
        },
      ),
      ...npm(
        "pinned",
        { dependencies: { parent: "^1.0.0" } },
        {
          "node_modules/parent": registry("parent", "1.0.0", {
            dependencies: { "example-lib": "2.4.0" },
          }),
          "node_modules/example-lib": registry("example-lib", "2.4.0"),
        },
      ),
      ...npm(
        "orphan",
        { dependencies: { other: "^1.0.0" } },
        {
          "node_modules/other": registry("other", "1.0.0"),
          "node_modules/example-lib": registry("example-lib", "2.4.0", { extraneous: true }),
        },
      ),
    });
    const result = await assess(repo.path, repo.revision, [
      alert({ number: 1, manifest: "refresh/package-lock.json", relationship: "transitive" }),
      alert({ number: 2, manifest: "pinned/package-lock.json", relationship: "unknown" }),
      alert({ number: 3, manifest: "orphan/package-lock.json", relationship: "transitive" }),
    ]);
    expect(one(result, 1)).toMatchObject({
      approach: "migration",
      installed: "2.4.0",
      source: "refresh/package-lock.json",
      target: "2.4.3",
      files: ["refresh/package-lock.json"],
    });
    expect(one(result, 1).reason).toContain("comes in through parent");
    expect(one(result, 2)).toMatchObject({ approach: "migration", target: null });
    expect(one(result, 2).reason).toContain("parent update");
    expect(one(result, 3).approach).toBe("decision");
    expect(one(result, 3).reason).toContain("dependency path is unclear");
  });

  it("reports affected copies with different versions without naming one installed", async () => {
    const repo = repository(
      npm(
        "",
        { dependencies: { a: "^1.0.0", b: "^1.0.0" } },
        {
          "node_modules/a": registry("a", "1.0.0", { dependencies: { "example-lib": "^2.1.0" } }),
          "node_modules/b": registry("b", "1.0.0", { dependencies: { "example-lib": "2.2.0" } }),
          "node_modules/example-lib": registry("example-lib", "2.1.0"),
          "node_modules/b/node_modules/example-lib": registry("example-lib", "2.2.0"),
        },
      ),
    );
    const result = one(
      await assess(repo.path, repo.revision, [alert({ number: 1, relationship: "transitive" })]),
      1,
    );
    expect(result).toMatchObject({ approach: "migration", installed: null, target: null });
    expect(result.reason).toContain("example-lib (2.1.0, 2.2.0) comes in through a, b");
  });
});

describe("assess on unsupported or conflicting evidence", () => {
  it("names the reason instead of guessing a bump", async () => {
    const lib = { "node_modules/example-lib": registry("example-lib", "2.4.0") };
    const caret = { dependencies: { "example-lib": "^2.4.0" } };
    const repo = repository({
      ...npm("yarn", caret, lib),
      "yarn/yarn.lock": "# yarn lockfile v1\n",
      ...npm("stale", { dependencies: { "example-lib": "^3.0.0" } }, lib, {
        root: { dependencies: { "example-lib": "^2.4.0" } },
      }),
      ...npm("git", { dependencies: { "example-lib": "github:example/lib" } }, lib),
      ...npm("tag", { dependencies: { "example-lib": "latest" } }, lib),
      ...npm(
        "undeclared",
        { dependencies: { other: "^1.0.0" } },
        {
          ...lib,
          "node_modules/other": registry("other", "1.0.0", {
            dependencies: { "example-lib": "^2.4.0" },
          }),
        },
      ),
      ...npm("declared", caret, lib),
      ...npm("outside", caret, { "node_modules/example-lib": registry("example-lib", "2.4.5") }),
      ...npm("override", caret, lib, { pkg: { overrides: { foo: { "example-lib": "2.4.0" } } } }),
      ...npm(
        "twice",
        { dependencies: { "example-lib": "^2.4.0" }, devDependencies: { "example-lib": "^2.3.0" } },
        lib,
      ),
      ...npm("v1", caret, lib, { lockfileVersion: 1 }),
      ...npm(
        "beta",
        { dependencies: { "example-lib": "^2.3.0" } },
        {
          "node_modules/example-lib": registry("example-lib", "2.4.0-beta.1"),
        },
      ),
      ...npm("alias", caret, {
        "node_modules/example-lib": registry("example-lib", "2.4.0", { name: "evil-lib" }),
      }),
      ...npm("tarball", caret, {
        "node_modules/example-lib": { version: "2.4.0", resolved: "file:../example-lib-2.4.0.tgz" },
      }),
      ...npm("drift", caret, { "node_modules/example-lib": registry("example-lib", "2.3.0") }),
      ...npm(
        "workspace",
        {},
        {
          "packages/app": {
            name: "app",
            version: "1.0.0",
            dependencies: { "example-lib": "^2.4.0" },
          },
          "node_modules/app": { resolved: "packages/app", link: true },
          ...lib,
        },
        { pkg: { workspaces: ["packages/*"] }, root: { workspaces: ["packages/*"] } },
      ),
      // Separate directories: an unreadable range makes every alert of its directory undecidable.
      ...npm("range", caret, lib),
      ...npm("patch", caret, lib),
      "broken/package.json": "{ not json",
      "broken/package-lock.json": "{}",
      "nolock/package.json": { name: "demo", dependencies: { "example-lib": "^2.4.0" } },
      "shrink/package.json": { name: "demo", dependencies: { "example-lib": "^2.4.0" } },
      "shrink/npm-shrinkwrap.json": {
        lockfileVersion: 3,
        packages: { "": { dependencies: { "example-lib": "^2.4.0" } }, ...lib },
      },
      "shrink/package-lock.json": { lockfileVersion: 3, packages: {} },
    });
    const cases: [Partial<Alert>, RegExp][] = [
      [
        { manifest: "yarn/package-lock.json" },
        /yarn\/yarn\.lock beside yarn\/package\.json is not supported/,
      ],
      [{ manifest: "pnpm/pnpm-lock.yaml" }, /pnpm-lock\.yaml is not supported/],
      [
        { ecosystem: "pip", package: "requests", manifest: "requirements.txt" },
        /^Dependencies in pip are not assessed/,
      ],
      [
        { ecosystem: "pip; rm -rf /", manifest: "requirements.txt" },
        /^Dependencies in this ecosystem are not assessed/,
      ],
      [{ manifest: "stale/package-lock.json" }, /out of sync with stale\/package\.json/],
      [{ manifest: "git/package.json" }, /not a plain semver range/],
      [{ manifest: "tag/package.json" }, /not a plain semver range/],
      [
        { manifest: "undeclared/package-lock.json", relationship: "direct" },
        /reports a direct dependency/,
      ],
      [
        { manifest: "declared/package-lock.json", relationship: "transitive" },
        /reports a transitive dependency/,
      ],
      [{ manifest: "outside/package-lock.json" }, /may await a GitHub rescan/],
      [{ manifest: "override/package.json" }, /overrides example-lib/],
      [{ manifest: "twice/package.json" }, /conflicting constraints/],
      [{ manifest: "v1/package-lock.json" }, /not lockfile version 2 or 3/],
      [{ manifest: "beta/package-lock.json" }, /2\.4\.0-beta\.1 is a prerelease/],
      [{ manifest: "alias/package-lock.json" }, /alias, bundle, link or non-registry source/],
      [{ manifest: "tarball/package-lock.json" }, /alias, bundle, link or non-registry source/],
      [
        { manifest: "drift/package-lock.json", range: "< 2.4.3" },
        /does not satisfy \^2\.4\.0 .* stale/,
      ],
      [{ manifest: "workspace/package-lock.json" }, /workspace package packages\/app/],
      [
        { manifest: "broken/package.json" },
        /broken\/package\.json at the revision is not valid JSON/,
      ],
      [{ manifest: "nolock/package.json" }, /no package-lock\.json beside nolock\/package\.json/],
      [{ manifest: "shrink/package-lock.json" }, /npm resolves from shrink\/npm-shrinkwrap\.json/],
      [
        { manifest: "range/package-lock.json", range: "affected" },
        /affected range of GHSA-aaaa-bbbb-cccc cannot be read/,
      ],
      [
        { manifest: "patch/package-lock.json", patched: "soon" },
        /patched version of example-lib cannot be read/,
      ],
      [{ manifest: "" }, /names no manifest/],
      [{ package: "Example Lib" }, /not a plain npm name/],
    ];
    const alerts = cases.map(([overrides], index) => alert({ ...overrides, number: index + 1 }));
    const result = await assess(repo.path, repo.revision, alerts);
    cases.forEach(([, reason], index) => {
      const found = one(result, index + 1);
      const label = `case ${String(index + 1)}`;
      expect(found.approach, label).toBe("decision");
      expect(found.target, label).toBeNull();
      expect(found.reason, label).toMatch(reason);
    });
    // The shrinkwrap is what npm installs; a matching alert is assessed from it.
    const shrink = one(
      await assess(repo.path, repo.revision, [
        alert({ number: 99, manifest: "shrink/package.json" }),
      ]),
      99,
    );
    expect(shrink).toMatchObject({ approach: "bump", source: "shrink/npm-shrinkwrap.json" });
  });

  it("does not recommend a direct bump that would leave a vulnerable npm alias installed", async () => {
    const repo = repository(
      npm(
        "",
        { dependencies: { "example-lib": "^2.4.0", "legacy-lib": "npm:example-lib@2.4.0" } },
        {
          "node_modules/example-lib": registry("example-lib", "2.4.0"),
          "node_modules/legacy-lib": registry("example-lib", "2.4.0", { name: "example-lib" }),
        },
      ),
    );
    const result = one(await assess(repo.path, repo.revision, [alert({ number: 1 })]), 1);
    expect(result).toMatchObject({ approach: "decision", target: null });
    expect(result.reason).toContain("alias");
  });

  it("keeps authenticated URLs out of direct, conflicting and peer constraint diagnostics", async () => {
    const hidden = "git+https://user:DO-NOT-PUBLISH@example.test/lib.git";
    const lib = { "node_modules/example-lib": registry("example-lib", "2.4.0") };
    const direct = { dependencies: { "example-lib": "^2.4.0" } };
    const repo = repository({
      ...npm("direct", { dependencies: { "example-lib": hidden } }, lib),
      ...npm("conflict", { ...direct, devDependencies: { "example-lib": hidden } }, lib),
      ...npm("peer", direct, {
        ...lib,
        "node_modules/other": registry("other", "1.0.0", {
          peerDependencies: { "example-lib": hidden },
        }),
      }),
    });
    const result = await assess(
      repo.path,
      repo.revision,
      ["direct", "conflict", "peer"].map((dir, i) =>
        alert({ number: i + 1, manifest: `${dir}/package-lock.json` }),
      ),
    );
    expect([...result.values()].map((r) => r.approach)).toEqual([
      "decision",
      "decision",
      "migration",
    ]);
    expect(JSON.stringify([...result.values()])).not.toContain("DO-NOT-PUBLISH");
  });

  it("never reads outside the repository or through links", async () => {
    const repo = repository({ "README.md": "demo\n" });
    // Vulnerable-looking files outside the repository, reachable only by escaping it.
    const outside = join(repo.root, "outside");
    write(outside, CARET);
    symlinkSync(outside, join(repo.path, "linked"));
    mkdirSync(join(repo.path, "filelink"));
    symlinkSync(join(outside, "package.json"), join(repo.path, "filelink", "package.json"));
    symlinkSync(
      join(outside, "package-lock.json"),
      join(repo.path, "filelink", "package-lock.json"),
    );
    const revision = repo.commit({});
    const unsafe = [
      "../outside/package-lock.json",
      "/etc/package-lock.json",
      "a/../../outside/package-lock.json",
      "./package-lock.json",
      "a\\..\\package-lock.json",
      "-C/package-lock.json",
      "pkg:*/package-lock.json",
      "a//package-lock.json",
      "a/\npackage-lock.json",
    ];
    const alerts = [
      ...unsafe.map((manifest, index) => alert({ number: index + 1, manifest })),
      alert({ number: 50, manifest: "linked/package-lock.json" }),
      alert({ number: 51, manifest: "filelink/package-lock.json" }),
    ];
    const result = await assess(repo.path, revision, alerts);
    unsafe.forEach((manifest, index) => {
      const found = one(result, index + 1);
      expect(found, manifest).toMatchObject({
        approach: "decision",
        installed: null,
        source: null,
        files: [],
      });
      expect(found.reason, manifest).toBe("The manifest is not a plain repository path.");
    });
    expect(one(result, 50).reason).toBe("There is no linked/package.json at the revision.");
    expect(one(result, 51).reason).toBe(
      "filelink/package.json at the revision is not a regular file.",
    );
    for (const found of result.values()) expect(found.installed).toBeNull();
  });

  it("assesses only open alerts and needs no checkout when none are open", async () => {
    const missing = join(scratch(), "missing");
    expect((await assess(missing, "nope", [alert({ number: 1, state: "fixed" })])).size).toBe(0);
    const repo = repository(CARET);
    const result = await assess(repo.path, repo.revision, [
      alert({ number: 1, state: "dismissed" }),
      alert({ number: 2, state: "auto_dismissed" }),
      alert({ number: 3, state: "fixed" }),
      alert({ number: 4 }),
    ]);
    expect([...result.keys()]).toEqual([4]);
    const elsewhere = one(await assess(missing, repo.revision, [alert({ number: 1 })]), 1);
    expect(elsewhere.reason).toContain("not in the local checkout");
  });
});

describe("matching update pull requests", () => {
  it("verifies only a compatible safe target with corroborated files", async () => {
    const repo = repository({
      ...CARET,
      ...npm(
        "web",
        { dependencies: { "example-lib": "^2.4.0" } },
        {
          "node_modules/example-lib": registry("example-lib", "2.4.0"),
        },
      ),
    });
    const bumped = (version: string, extra: Record<string, Record<string, unknown>> = {}) =>
      repo.commit(
        npm(
          "",
          { dependencies: { "example-lib": "^2.4.0" } },
          {
            "node_modules/example-lib": registry("example-lib", version),
            ...extra,
          },
        ),
      );
    const headSha = bumped("2.4.3");
    const newer = bumped("2.4.4");
    const unrelated = bumped("2.4.0", { "node_modules/other": registry("other", "1.0.1") });
    const alias = bumped("2.4.3", {
      "node_modules/legacy": registry("example-lib", "2.4.0", { name: "example-lib" }),
    });
    const pulls = [
      pull(42, { headSha }),
      pull(43, { manifests: [], headSha }),
      pull(44, { target: "3.0.0" }),
      pull(45, { target: "2.4.2" }),
      pull(46, { package: "other-lib" }),
      pull(47, { manifests: ["web/package-lock.json"] }),
      pull(48, {
        ecosystem: "npm_and_yarn",
        target: "2.4.4",
        manifests: ["package-lock.json"],
        headSha: newer,
      }),
      pull(49, { manifests: ["package-lock.json", "src/index.js"], headSha }),
      pull(50, { target: null }),
      pull(51, { ecosystem: "pip" }),
      pull(52, { target: "2.4.3-rc.1" }),
      pull(53, { headSha: unrelated }),
      pull(54, { headSha: alias }),
      pull(55),
      pull(42),
    ];
    const result = one(await assess(repo.path, repo.revision, [alert({ number: 1 })], pulls), 1);
    expect(result.matches).toEqual([
      { number: 42, verified: true },
      { number: 43, verified: false },
      { number: 44, verified: false },
      { number: 45, verified: false },
      { number: 48, verified: true },
      { number: 49, verified: false },
      { number: 50, verified: false },
      { number: 52, verified: false },
      { number: 53, verified: false },
      { number: 54, verified: false },
      { number: 55, verified: false },
    ]);
  });

  it("requires package.json in the pull request when the constraint must change", async () => {
    const repo = repository(
      npm(
        "",
        { dependencies: { "example-lib": "2.4.0" } },
        {
          "node_modules/example-lib": registry("example-lib", "2.4.0"),
        },
      ),
    );
    const headSha = repo.commit(
      npm(
        "",
        { dependencies: { "example-lib": "2.4.3" } },
        { "node_modules/example-lib": registry("example-lib", "2.4.3") },
      ),
    );
    const result = one(
      await assess(
        repo.path,
        repo.revision,
        [alert({ number: 1 })],
        [pull(1, { manifests: ["package-lock.json"], headSha }), pull(2, { headSha })],
      ),
      1,
    );
    expect(result.matches).toEqual([
      { number: 1, verified: false },
      { number: 2, verified: true },
    ]);
  });

  it("leaves pull requests for a migration or decision to human confirmation", async () => {
    const repo = repository(
      npm(
        "",
        { dependencies: { "example-lib": "^1.8.4" } },
        {
          "node_modules/example-lib": registry("example-lib", "1.8.4"),
        },
      ),
    );
    const result = await assess(
      repo.path,
      repo.revision,
      [
        alert({ number: 1, range: "< 2.4.3" }),
        alert({
          number: 2,
          ecosystem: "pip",
          package: "example-lib",
          manifest: "requirements.txt",
        }),
      ],
      [
        pull(7, { target: "2.4.3" }),
        pull(8, { ecosystem: "pip", manifests: ["requirements.txt"] }),
      ],
    );
    expect(one(result, 1)).toMatchObject({
      approach: "migration",
      matches: [{ number: 7, verified: false }],
    });
    expect(one(result, 2)).toMatchObject({
      approach: "decision",
      matches: [{ number: 8, verified: false }],
    });
  });
});
