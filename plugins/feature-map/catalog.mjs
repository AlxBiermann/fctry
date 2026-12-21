// @ts-check
/** The same checkout and evidence rules for the daemon and the local verifier. No project imports. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, posix } from "node:path";
import { promisify } from "node:util";
import { parseMap } from "./format.mjs";

const exec = promisify(execFile);
const SKILLS = ".agents/skills";
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ARTIFACT =
  /^\.agents\/skills\/(verify-[^/]+)\/(?:features\/(.+)\.(md|fctry\.json)|drivers\/(.+)\.mjs)$/;
export const CHECKPOINT = ".fctry/feature-map.json";
export const ARTIFACT_DIRS = ["features", "drivers"].map((dir) => `${SKILLS}/verify-*/${dir}/**`);
const METADATA = /^\.agents\/skills\/verify-[^/]+\/(?:features|drivers)\//;
const metadata = /** @param {string} path */ (path) => path === CHECKPOINT || METADATA.test(path);

/** Cheap opt-in check for task briefs and gates. Never traverse a skills symlink. @param {string} root */
export async function hasMaps(root) {
  try {
    for (const dir of [".agents", SKILLS])
      if (!(await lstat(join(root, dir))).isDirectory()) return false;
    const entries = await readdir(join(root, SKILLS), { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith("verify-")) continue;
      const names = await readdir(join(root, SKILLS, entry.name));
      if (names.includes("features") || names.includes("drivers")) return true;
    }
    return false;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

/** @param {string[]} paths */
export function touchesMaps(paths) {
  return paths.some((path) => ARTIFACT.test(path) && !path.endsWith("/features/README.md"));
}

/** @param {string} cwd @param {string[]} args @param {AbortSignal} [signal] */
export async function git(cwd, args, signal) {
  const { stdout } = await exec(
    "git",
    ["--no-replace-objects", "-c", "core.fsmonitor=false", ...args],
    {
      cwd,
      signal,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
        ),
        GIT_NO_LAZY_FETCH: "1",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0",
      },
    },
  );
  return stdout;
}

/**
 * Git's -t distinguishes cached (H), deleted (R) and untracked (?) entries. Unstaged
 * deletions have both a cached and a deleted entry. Count each visible path once.
 * @param {string} cwd @param {AbortSignal | undefined} signal @param {string[]} [paths]
 */
async function inventory(cwd, signal, paths = []) {
  const stdout = await git(
    cwd,
    [
      "ls-files",
      "-z",
      "-t",
      "--cached",
      "--deleted",
      "--others",
      "--exclude-standard",
      "--",
      ...paths,
    ],
    signal,
  );
  /** @type {Set<string>} */
  const files = new Set();
  for (const entry of stdout.split("\0")) {
    if (!entry) continue;
    const path = entry.slice(2);
    if (entry[0] === "R") files.delete(path);
    else files.add(path);
  }
  return files;
}

/** Never read through a symlink, including one replacing a tracked directory.
 * @param {string} root @param {string} path */
async function regular(root, path) {
  const file = join(root, path);
  if ((await realpath(file)) !== file || !(await lstat(file)).isFile())
    throw new Error(`${path}: expected a regular file, not a link or directory`);
  return file;
}

const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** @param {string[]} covers */
function matcher(covers) {
  // Avoid running the glob engine for every file of every package in a monorepo.
  const patterns = covers.map((glob) => {
    const wildcard = glob.search(/[?*]/);
    return { glob, prefix: wildcard < 0 ? null : glob.slice(0, wildcard) };
  });
  return /** @param {string} file */ (file) =>
    patterns.some(({ glob, prefix }) =>
      prefix === null ? file === glob : file.startsWith(prefix) && posix.matchesGlob(file, glob),
    );
}

/** @param {string} root @param {string} path */
export async function readText(root, path) {
  const handle = await open(await regular(root, path), READ_FLAGS);
  try {
    if ((await handle.stat()).size > 1024 * 1024) throw new Error(`${path}: larger than 1 MiB`);
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

/** @param {string} root @param {string} path @param {AbortSignal | undefined} signal */
async function hashFile(root, path, signal) {
  const handle = await open(await regular(root, path), READ_FLAGS);
  try {
    const hash = createHash("sha256");
    hash.update((await handle.stat()).mode & 0o111 ? "executable\0" : "file\0");
    for await (const chunk of handle.createReadStream({ autoClose: false, signal }))
      hash.update(chunk);
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

/**
 * Each path and content digest is bound to this run, including additions, removals and renames.
 * Hash overlapping files only once per scan, never cache a digest across worktree changes.
 * @param {string} key @param {string} root @param {string[]} files
 * @param {Map<string,string>} hashes @param {AbortSignal | undefined} signal
 */
async function fingerprint(key, root, files, hashes, signal) {
  const digest = createHash("sha256").update(key).update("\0");
  for (const file of files) {
    signal?.throwIfAborted();
    let hash = hashes.get(file);
    if (!hash) {
      hash = await hashFile(root, file, signal);
      hashes.set(file, hash);
    }
    digest.update(file).update("\0").update(hash);
  }
  return digest.digest("hex");
}

/** @param {string} key @param {string} text @param {string} inputs */
export function evidence(key, text, inputs) {
  return {
    schema: 1,
    key,
    verdict: "pass",
    inputs,
    map: createHash("sha256").update(text).digest("hex"),
  };
}

/** @param {string} text @param {ReturnType<typeof evidence>} expected */
function matchesRecord(text, expected) {
  try {
    const record = JSON.parse(text);
    return (
      record?.schema === expected.schema &&
      record.verdict === expected.verdict &&
      record.key === expected.key &&
      record.map === expected.map &&
      record.inputs === expected.inputs
    );
  } catch {
    return false;
  }
}

/** @param {Set<string>} visible @param {string} [only] */
function index(visible, only) {
  const problems = [];
  /** @type {Map<string, {dir:string, id:string, path:string}>} */
  const maps = new Map();
  const sources = [];
  for (const path of visible) {
    if (!metadata(path)) {
      sources.push(path);
      continue;
    }
    const match = ARTIFACT.exec(path);
    if (!match || path.endsWith("/features/README.md")) continue;
    const [, skill = "", name, , driver] = match;
    const id = name ?? driver ?? "";
    if (!SLUG.test(skill) || !SLUG.test(id)) {
      problems.push(`${path}: use kebab-case for the skill and feature id`);
      continue;
    }
    const key = `${skill}/${id}`;
    const dir = `${SKILLS}/${skill}`;
    const map = `${dir}/features/${id}.md`;
    if (!visible.has(map)) problems.push(`${path}: missing ${map}`);
    else if (path === map && (!only || only === key)) maps.set(key, { dir, id, path });
  }
  return { maps, sources, problems };
}

/** Route a committed diff using just the map index, never the source inventory or evidence hashes.
 * @param {string} root @param {string[]} changed */
export async function mapChanges(root, changed) {
  const visible = await inventory(
    root,
    undefined,
    ARTIFACT_DIRS.map((path) => `:(glob)${path}`),
  );
  const { maps, problems } = index(visible);
  const uncovered = new Set(changed);
  const affected = [];
  for (const [key, { path, dir, id }] of maps) {
    const map = parseMap(await readText(root, path));
    problems.push(...map.problems.map((issue) => `${path}: ${issue}`));
    const driver = `${dir}/drivers/${id}.mjs`;
    if (!visible.has(driver)) problems.push(`Missing driver ${driver}`);
    else await regular(root, driver);
    const matches = matcher(map.covers);
    const files = changed.filter(
      (file) => file === `${dir}/scripts/drive.mjs` || file === `${dir}/app.mjs` || matches(file),
    );
    if (!files.length) continue;
    affected.push({ key, path, driver, changed: files });
    for (const file of files) uncovered.delete(file);
  }
  return { affected, uncovered: [...uncovered], problems, count: maps.size };
}

/**
 * `key` restricts expensive reads to the requested feature. Only a local drive needs hashes
 * without a record; the gate checks structure everywhere but freshness only for affected maps.
 * @param {string} cwd @param {string[]} changed
 * @param {{key?: string, drive?: boolean, gate?: boolean, signal?: AbortSignal}} options
 */
export async function scan(cwd, changed, options = {}) {
  const root = await realpath(cwd);
  const visible = await inventory(root, options.signal);
  const { maps, sources, problems } = index(visible, options.key);
  sources.sort();
  const features = [];
  const covered = new Set();
  const uncovered = new Set(changed.filter((path) => !metadata(path)));
  /** @type {Map<string,string>} */
  const hashes = new Map();
  for (const [key, { dir, id, path }] of maps) {
    options.signal?.throwIfAborted();
    const driver = `${dir}/drivers/${id}.mjs`;
    const record = `${dir}/features/${id}.fctry.json`;
    const runners = [`${dir}/scripts/drive.mjs`, `${dir}/app.mjs`];
    const runner = runners.find((file) => visible.has(file)) ?? null;
    const own = new Set([path, driver, record, ...runners]);
    let text = "";
    const issues = [];
    try {
      text = await readText(root, path);
    } catch (error) {
      issues.push(error instanceof Error ? error.message : String(error));
    }
    const map = parseMap(text);
    if (!issues.length) issues.push(...map.problems);
    const covers = map.covers;
    const matches = matcher(covers);
    const files = sources.filter(matches);
    for (const file of files) covered.add(file);
    if (covers.length && !files.length) issues.push("No Git-visible files match covers");
    const related = changed.filter((file) => own.has(file) || (!metadata(file) && matches(file)));
    for (const file of related) uncovered.delete(file);
    const affected = related.length > 0;
    const check = !options.gate || affected;
    let inputs = "";
    let status = map.status ?? "invalid";
    try {
      if (!visible.has(driver)) throw new Error(`Missing driver ${driver}`);
      const code = runner ? [driver, runner] : [driver];
      if (
        !issues.length &&
        (options.drive || (check && status === "verified" && visible.has(record)))
      ) {
        const inputsToHash =
          runner && files.includes(runner) ? [driver, ...files] : [...code, ...files];
        inputs = await fingerprint(key, root, inputsToHash, hashes, options.signal);
      } else {
        for (const file of code) await regular(root, file);
      }
      if (issues.length) status = "invalid";
      else if (check && status === "verified" && !options.drive) {
        if (!visible.has(record)) {
          status = "stale";
          issues.push(`Missing verification record ${record}`);
        } else if (!matchesRecord(await readText(root, record), evidence(key, text, inputs))) {
          status = "stale";
          issues.push("Map, driver, harness or covered files differ from the verification record");
        }
      }
    } catch (error) {
      options.signal?.throwIfAborted();
      status = "invalid";
      issues.push(error instanceof Error ? error.message : String(error));
    }
    const summary = {
      key,
      title: map.title || id,
      path,
      status,
      lastVerified: map.lastVerified,
      covers,
      fileCount: files.length,
      affected,
      changed: related,
      problems: issues,
    };
    features.push({
      summary,
      files,
      markdown: map.markdown,
      text,
      inputs,
      driver,
      record,
      runner,
      dir,
      id,
    });
  }
  return {
    features,
    problems,
    coverage: { total: sources.length, covered: covered.size },
    uncovered: [...uncovered],
  };
}
