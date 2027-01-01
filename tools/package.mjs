#!/usr/bin/env node
// Builds the publishable npm package in dist/fctry/:
//   package.json        name "@alxbiermann/fctry", bin fctry -> bin/fctry.mjs, no runtime dependencies
//   bin/fctry.mjs       the CLI bundled with rolldown (core, mcp, MCP SDK, zod, commander inlined)
//   server/             the Nitro node-server output of apps/web (entry server/index.mjs)
//   public/             the static assets, beside server/ where Nitro looks for them (../public)
//   plugins/            the built-in core plugin and the optional plugins shipped with it
//   migrations/         the engine's SQL migrations
//   sdk/                plugin-sdk.d.ts and its README: the types `fctry plugin scaffold` copies
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PLUGIN_APPROVAL_FILE_CAP_BYTES } from "@fctry/core";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist", "fctry");
const cliDir = join(root, "packages", "cli");
const webOutput = join(root, "apps", "web", ".output");

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function step(message) {
  process.stdout.write(`package: ${message}\n`);
}

const cliPackage = readJson(join(cliDir, "package.json"));
const rootPackage = readJson(join(root, "package.json"));
const version = cliPackage.version;

step("building the web app");
execFileSync("pnpm", ["--filter", "@fctry/web", "build"], { cwd: root, stdio: "inherit" });
for (const required of ["server/index.mjs", "public"]) {
  if (!existsSync(join(webOutput, required))) {
    throw new Error(`The web build did not produce apps/web/.output/${required}`);
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

step("bundling the CLI");
// rolldown is a devDependency of @fctry/cli; resolve it from there, not from the workspace root.
const rolldownEntry = createRequire(join(cliDir, "package.json")).resolve("rolldown");
const { build } = await import(pathToFileURL(rolldownEntry).href);
const builtins = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);
await build({
  input: join(cliDir, "src", "bin.ts"),
  platform: "node",
  external: (id) => builtins.has(id) || id.startsWith("node:"),
  logLevel: "warn",
  output: {
    file: join(out, "bin", "fctry.mjs"),
    format: "esm",
    codeSplitting: false,
  },
});
const binFile = join(out, "bin", "fctry.mjs");
const binText = readFileSync(binFile, "utf8");
if (!binText.startsWith("#!/usr/bin/env node")) {
  writeFileSync(binFile, `#!/usr/bin/env node\n${binText}`);
}
chmodSync(binFile, 0o755);

step("copying the daemon, the plugins and the migrations");
cpSync(join(webOutput, "server"), join(out, "server"), { recursive: true });
cpSync(join(webOutput, "public"), join(out, "public"), { recursive: true });
const agentPlugins = ["herdr", "t3"];
cpSync(join(root, "plugins"), join(out, "plugins"), {
  recursive: true,
  filter: (source) =>
    !/\.test\.[cm]?[jt]s$/.test(source) &&
    !source.includes("node_modules") &&
    !agentPlugins.some((id) => source === join(root, "plugins", id)),
});
// Each runtime must be usable without workspace packages or TypeScript support in node_modules.
// Keep every dependency under its own plugin directory so approval covers the entire module graph.
for (const id of agentPlugins) {
  step(`bundling the optional ${id} plugin`);
  const dir = join(out, "plugins", id);
  mkdirSync(dir, { recursive: true });
  cpSync(join(root, "plugins", id, "fctry-plugin.json"), join(dir, "fctry-plugin.json"));
  const result = await build({
    input: join(root, "plugins", id, "server.mjs"),
    platform: "node",
    external: (name) => builtins.has(name) || name.startsWith("node:"),
    logLevel: "warn",
    output: {
      dir,
      format: "esm",
      entryFileNames: "server.mjs",
      chunkFileNames: "lib/[name]-[hash].mjs",
      // Keep each library together. Arbitrarily splitting a circular module graph (e.g. Zod)
      // can move a top-level initializer before the value it reads.
      codeSplitting: {
        groups: [
          { name: "zod", test: /node_modules[\\/]zod[\\/]/, priority: 30 },
          { name: "mcp", test: /node_modules[\\/]@modelcontextprotocol[\\/]/, priority: 20 },
          { name: "dependencies", test: /node_modules/, priority: 10 },
          { name: "shared", test: /packages[\\/](core|engine)[\\/]/ },
        ],
      },
    },
  });
  for (const chunk of result.output) {
    if (chunk.type === "chunk" && Buffer.byteLength(chunk.code) > PLUGIN_APPROVAL_FILE_CAP_BYTES) {
      throw new Error(`${id}/${chunk.fileName} is too large for plugin approval`);
    }
  }
  // Exercise the generated module graph now. Circular chunk initialization can fail at import
  // time even when every TypeScript source test passes. Registration still belongs to the host.
  const entry = await import(pathToFileURL(join(dir, "server.mjs")).href);
  if (typeof entry.default !== "function") throw new Error(`${id} has no server registration`);
}
cpSync(join(root, "packages", "engine", "migrations"), join(out, "migrations"), {
  recursive: true,
});
for (const name of ["plugin-sdk.d.ts", "README.md"]) {
  cpSync(join(root, "packages", "plugin-sdk", name), join(out, "sdk", name));
}
for (const name of ["README.md", "LICENSE", "LICENSE.md", "NOTICE"]) {
  if (existsSync(join(root, name))) cpSync(join(root, name), join(out, name));
}

const manifest = {
  name: "@alxbiermann/fctry",
  version,
  description: "Local software factory: daemon, web UI, MCP server and CLI",
  license: "Apache-2.0",
  homepage: "https://alxbiermann.github.io/fctry/",
  repository: { type: "git", url: "git+https://github.com/AlxBiermann/fctry.git" },
  type: "module",
  bin: { fctry: "bin/fctry.mjs" },
  engines: { node: rootPackage.engines?.node ?? ">=24.15" },
  files: ["bin", "server", "public", "plugins", "migrations", "sdk", "NOTICE"],
  publishConfig: { access: "public" },
};
writeFileSync(join(out, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);

step(`done: ${out}`);
