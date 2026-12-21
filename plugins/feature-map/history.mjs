// @ts-check
/** A project map describes a committed source tree, independently of individual driver runs. */
import { lstat, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ARTIFACT_DIRS, CHECKPOINT, git, mapChanges, readText } from "./catalog.mjs";

const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SOURCES = [CHECKPOINT, ...ARTIFACT_DIRS].map((path) => `:(exclude,glob)${path}`);
const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color"];

/** @param {string} root @returns {Promise<{createdCommit: string, lastCommit: string} | null>} */
export async function checkpoint(root) {
  try {
    await lstat(join(root, CHECKPOINT));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  const text = await readText(root, CHECKPOINT);
  const data = JSON.parse(text);
  if (
    data?.schema !== 1 ||
    typeof data.createdCommit !== "string" ||
    typeof data.lastCommit !== "string" ||
    !HASH.test(data.createdCommit) ||
    !HASH.test(data.lastCommit)
  )
    throw new Error(`Invalid ${CHECKPOINT}. Restore the saved commit hashes before updating.`);
  return { createdCommit: data.createdCommit, lastCommit: data.lastCommit };
}

/** @param {string} root @param {string} [ref] */
export async function commit(root, ref = "HEAD") {
  return (await git(root, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`])).trim();
}

/** Pin both ends, including the patch the agent reads. A rename affects both old and new globs.
 * @param {string} root @param {"create" | "update"} action */
export async function plan(root, action) {
  const saved = await checkpoint(root);
  if (action === "update" && !saved)
    throw new Error(`No ${CHECKPOINT}. Create the project map first.`);
  if (action === "create" && saved)
    throw new Error("This project already has a map checkpoint. Use update instead.");
  const head = await commit(root);
  const base = saved?.lastCommit ?? null;
  const range = base ? [base, head, "--", ...SOURCES] : [];
  /** @type {string[]} */
  let changed = [];
  if (base && base !== head) {
    try {
      await git(root, ["merge-base", "--is-ancestor", base, head]);
    } catch {
      throw new Error(
        `Cannot update: ${base} is missing or not an ancestor of ${head}. Restore the history or switch branches.`,
      );
    }
    const names = await git(root, [...DIFF, "--name-only", "-z", ...range]);
    changed = names.split("\0").filter(Boolean);
  }
  const current = base !== null && !changed.length;
  const diffCommand = changed.length
    ? `git --no-replace-objects ${DIFF.join(" ")} ${range.map((arg) => `'${arg}'`).join(" ")}`
    : null;
  return {
    action,
    createdCommit: saved?.createdCommit ?? head,
    base,
    head,
    current,
    changed,
    diffCommand,
  };
}

/** Only run explicitly in the checkout, after the agent has processed the complete plan.
 * @param {string[]} args */
async function finish(args) {
  const [base, head] = args;
  if (
    !base ||
    !head ||
    args.length !== 2 ||
    (base !== "create" && !HASH.test(base)) ||
    !HASH.test(head)
  )
    throw new Error("Use the finishCommand returned by feature-map_plan.");
  const root = await realpath(process.cwd());
  const dir = join(root, dirname(CHECKPOINT));
  await mkdir(dir, { recursive: true });
  if ((await realpath(dir)) !== dir)
    throw new Error(`Refusing a linked ${dirname(CHECKPOINT)} directory.`);
  const temp = `${CHECKPOINT}.lock`;
  await writeFile(temp, "", { flag: "wx" });
  try {
    const next = await plan(root, base === "create" ? "create" : "update");
    if (next.head !== head || (next.base ?? "create") !== base || next.current)
      throw new Error("The commit or map checkpoint changed. Request a new plan.");
    const { count, problems } = await mapChanges(root, []);
    if (!count) throw new Error("Create at least one map and driver before saving the checkpoint.");
    if (problems.length) throw new Error(problems.join("\n"));
    const state = { schema: 1, createdCommit: next.createdCommit, lastCommit: head };
    await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`);
    if ((await commit(root)) !== head) throw new Error("HEAD changed. Request a new plan.");
    await rename(temp, CHECKPOINT);
    console.log(`Mapped through ${head}. Include ${CHECKPOINT} with the maps.`);
  } finally {
    await rm(temp, { force: true });
  }
}

if (import.meta.main) {
  finish(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
