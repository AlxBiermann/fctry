// @ts-check
/** Run explicitly in the checkout, never from the daemon. */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { evidence, scan } from "./catalog.mjs";
import { markVerified } from "./format.mjs";

/** @param {string} path @param {string} text */
async function replace(path, text) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, text, { flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

/** @param {string} key */
async function snapshot(key) {
  const { features } = await scan(process.cwd(), [], { key, drive: true });
  const feature = features[0];
  if (!feature) throw new Error(`No Git-visible map for ${key}. Run from the checkout root.`);
  if (feature.summary.status === "invalid") throw new Error(feature.summary.problems.join("; "));
  return feature;
}

/** @param {Awaited<ReturnType<typeof snapshot>>} feature @param {boolean} record */
async function drive({ id, driver, runner, dir }, record) {
  const aletha = runner === `${dir}/app.mjs`;
  const args = aletha
    ? ["verify", "drive", id, "--skill", dir, "--root", ".", ...(record ? ["--record"] : [])]
    : runner
      ? [runner, id]
      : [join(import.meta.dirname, "driver.mjs"), driver, id];
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(?:GIT_|NODE_OPTIONS$|SSH_AUTH_SOCK$)|(?:TOKEN|PASSWORD|SECRET|PRIVATE_KEY|API_KEY)$/i.test(
          key,
        ),
    ),
  );
  const { stdout, stderr } = await promisify(execFile)(aletha ? "aletha" : process.execPath, args, {
    env,
    timeout: 120_000,
    killSignal: "SIGKILL",
    maxBuffer: 8 * 1024 * 1024,
    encoding: "utf8",
  });
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  const verdict = `${aletha ? "verify " : ""}drive ${id}: ok`;
  if (stdout.trimEnd().split("\n").at(-1) !== verdict)
    throw new Error(`Driver exited without a verdict. Expected ${verdict}`);
}

/** @param {string[]} args */
async function main(args) {
  const [key, option] = args;
  if (!key || args.length > 2 || (option !== undefined && option !== "--record")) {
    throw new Error("Usage: node verify.mjs verify-app/feature [--record]");
  }
  const record = option === "--record";
  const before = await snapshot(key);
  // Invalidate a previous pass even if the driver fails, times out or is interrupted.
  if (record) await rm(before.record, { force: true });
  await drive(before, record);
  const after = await snapshot(key);
  const date = new Date().toISOString().slice(0, 10);
  const text = record ? markVerified(before.text, date) : before.text;
  // For a generated Aletha skill its CLI owns the map update and its separate .run.json.
  const expected = before.runner === `${before.dir}/app.mjs` ? text : before.text;
  if (after.inputs !== before.inputs || after.text !== expected) {
    throw new Error(
      "The map, driver, harness or covered files changed during the drive. Run again on a stable checkout.",
    );
  }
  if (!record) return;
  if (after.text !== text) await replace(before.summary.path, text);
  await replace(before.record, `${JSON.stringify(evidence(key, text, before.inputs), null, 2)}\n`);
  const { stdout } = await promisify(execFile)("git", [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    before.record,
  ]);
  if (!stdout)
    throw new Error(
      `Git ignores ${before.record}. Include it in the checkout before relying on this pass.`,
    );
  console.log(`Recorded ${key} in ${before.record}`);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
