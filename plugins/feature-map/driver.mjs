// @ts-check
/** Child process for standalone drivers. An early process.exit(0) is not a pass. */
import { pathToFileURL } from "node:url";

const [, , file, id] = process.argv;
if (!file || !id) throw new Error("Use verify.mjs to run a feature driver");
const unfinished = () => {
  process.exitCode = 1;
};
process.on("exit", unfinished);
const { default: drive } = await import(pathToFileURL(file).href);
if (typeof drive !== "function") throw new Error(`${file}: export a default function`);
if ((await drive()) === false) throw new Error(`${file}: driver returned false`);
process.off("exit", unfinished);
console.log(`drive ${id}: ok`);
