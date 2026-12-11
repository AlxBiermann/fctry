import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { ENTRY_SKILLS } from "@fctry/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Io } from "./io.ts";
import { VERSION } from "./paths.ts";
import { installerFor, update } from "./update.ts";
import type { UpdateDeps, UpdateOptions } from "./update.ts";

let root: string;
let home: string;
let userHome: string;
let corePlugin: string;
let bin: string;
let log: string;
let stdout: string;
let server: Server | null;

/** A port nothing listens on: taken from a server that is closed again. */
async function closedPort(): Promise<number> {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}

async function writePort(port: number): Promise<void> {
  await writeFile(join(home, "config.json"), JSON.stringify({ port }));
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "fctry-update-"));
  home = join(root, "fctry-home");
  userHome = join(root, "user");
  corePlugin = join(root, "core-plugin");
  bin = join(root, "bin");
  log = join(root, "calls.log");
  stdout = "";
  server = null;
  await mkdir(join(home, "run"), { recursive: true });
  await mkdir(userHome, { recursive: true });
  await mkdir(bin, { recursive: true });
  for (const name of ENTRY_SKILLS) {
    await mkdir(join(corePlugin, "skills", name), { recursive: true });
    await writeFile(
      join(corePlugin, "skills", name, "SKILL.md"),
      `---\nname: ${name}\ndescription: The ${name} entry point\n---\n\n# ${name}\n`,
    );
  }
  // Never the port of a real daemon on this machine.
  await writePort(await closedPort());
});

afterEach(async () => {
  if (server !== null) {
    server.close();
    await once(server, "close");
  }
  await rm(root, { recursive: true, force: true });
});

function io(): Io {
  return {
    env: {
      HOME: userHome,
      FCTRY_HOME: home,
      FCTRY_CORE_PLUGIN: corePlugin,
      PATH: `${bin}:/usr/bin:/bin`,
    },
    cwd: root,
    stdin: Readable.from([""]),
    stdout: { write: (text: string) => (stdout += text) },
    stderr: { write: () => true },
  };
}

/** A command on the test PATH that records its arguments, prints `output` and exits with 0. */
async function fakeCommand(name: string, output = ""): Promise<void> {
  const file = join(bin, name);
  const print = output === "" ? "" : `echo "${output}"\n`;
  await writeFile(file, `#!/bin/sh\necho "${name} $*" >> '${log}'\n${print}exit 0\n`);
  await chmod(file, 0o755);
}

/** A fake new `fctry`: prints `version` for `--version`, else records its arguments. */
async function fakeFctry(version: string): Promise<void> {
  const file = join(bin, "fctry");
  await writeFile(
    file,
    `#!/bin/sh\necho "fctry $*" >> '${log}'\nif [ "$1" = "--version" ]; then echo ${version}; else echo "synced"; fi\n`,
  );
  await chmod(file, 0o755);
}

const calls = async () => (await readFile(log, "utf8")).trim().split("\n");

const SYNC: UpdateOptions = { install: false, restart: true };
const deps = (latest: string, packageRoot: string | null = null): UpdateDeps => ({
  packageRoot,
  latestVersion: () => Promise.resolve(latest),
});

describe("installerFor", () => {
  const spec = "@alxbiermann/fctry@0.3.0";

  it("picks the package manager from the installed package's path", () => {
    expect(installerFor("/usr/local/lib/node_modules/@alxbiermann/fctry", spec)).toEqual([
      "npm",
      "install",
      "-g",
      spec,
    ]);
    expect(
      installerFor(
        "/Users/a/Library/pnpm/global/5/.pnpm/@alxbiermann+fctry@0.2.2/node_modules/@alxbiermann/fctry",
        spec,
      ),
    ).toEqual(["pnpm", "add", "-g", spec]);
    expect(
      installerFor("/Users/a/.bun/install/global/node_modules/@alxbiermann/fctry", spec),
    ).toEqual(["bun", "add", "-g", spec]);
    expect(
      installerFor("/Users/a/.npm/_npx/1a2b/node_modules/@alxbiermann/fctry", spec),
    ).toBeNull();
    expect(installerFor("/opt/fctry", spec)).toBeNull();
  });
});

describe("fctry update --check", () => {
  it("says a newer release is available", async () => {
    await update(io(), { check: true, install: true, restart: true }, deps("99.0.0"));
    expect(stdout).toBe(
      `fctry ${VERSION} is installed, 99.0.0 is available. Run "fctry update".\n`,
    );
  });

  it("says the installed release is the newest", async () => {
    await update(io(), { check: true, install: true, restart: true }, deps(VERSION));
    expect(stdout).toBe(`fctry ${VERSION} is installed; the newest release is ${VERSION}.\n`);
  });

  it("names the manual way when the registry does not answer", async () => {
    await expect(
      update(
        io(),
        { check: true, install: true, restart: true },
        { packageRoot: null, latestVersion: () => Promise.reject(new Error("offline")) },
      ),
    ).rejects.toThrow(
      'Could not read the newest release from the npm registry: offline. Install it yourself, then run "fctry update --no-install".',
    );
  });
});

describe("fctry update install", () => {
  const npmRoot = "/x/lib/node_modules/@alxbiermann/fctry";

  it("installs with npm, checks the new binary and hands over to it", async () => {
    await fakeCommand("npm");
    await fakeFctry("99.0.0");
    await update(io(), { install: true, restart: true }, deps("99.0.0", npmRoot));
    expect(await calls()).toEqual([
      "npm install -g @alxbiermann/fctry@99.0.0",
      "fctry --version",
      "fctry update --no-install",
    ]);
    expect(stdout).toBe(
      "Installing @alxbiermann/fctry@99.0.0 with npm …\n✔ Installed fctry 99.0.0\nsynced\n",
    );
  });

  it("passes --no-restart on to the new binary", async () => {
    await fakeCommand("npm");
    await fakeFctry("99.0.0");
    await update(io(), { install: true, restart: false }, deps("99.0.0", npmRoot));
    expect((await calls()).at(-1)).toBe("fctry update --no-install --no-restart");
  });

  it("stops when fctry on PATH is not the installed release", async () => {
    await fakeCommand("npm");
    await fakeFctry("98.0.0");
    await expect(
      update(io(), { install: true, restart: true }, deps("99.0.0", npmRoot)),
    ).rejects.toThrow(
      `Installed @alxbiermann/fctry@99.0.0, but "fctry" on PATH (${join(bin, "fctry")}) reports 98.0.0.`,
    );
    expect(await calls()).toEqual(["npm install -g @alxbiermann/fctry@99.0.0", "fctry --version"]);
  });

  it("points a checkout to git", async () => {
    await expect(
      update(io(), { install: true, restart: true }, deps("99.0.0", null)),
    ).rejects.toThrow("This fctry runs from a checkout.");
  });

  it("goes on with the sync when nothing newer exists", async () => {
    await update(io(), { install: true, restart: true }, deps(VERSION, npmRoot));
    expect(stdout).toContain(`✔ fctry ${VERSION} is installed; the newest release is ${VERSION}\n`);
    expect(stdout).toContain(`fctry ${VERSION} is up to date.\n`);
  });
});

describe("fctry update --no-install", () => {
  it("says what to run when no harness has the entry skills", async () => {
    await update(io(), SYNC, deps(VERSION));
    expect(stdout).toBe(
      [
        `✔ The daemon is not running; "fctry up" starts ${VERSION}`,
        '- No harness has the fctry entry skills yet. Run "fctry setup".',
        `fctry ${VERSION} is up to date.`,
        "",
      ].join("\n"),
    );
  });

  it("rewrites the entry skills in ~/.agents/skills", async () => {
    const start = join(userHome, ".agents/skills/fctry-start/SKILL.md");
    await mkdir(join(start, ".."), { recursive: true });
    await writeFile(start, "old\n");
    await update(io(), SYNC, deps(VERSION));
    expect(await readFile(start, "utf8")).toBe(
      "---\nname: fctry-start\ndescription: The start entry point\n---\n\n# start\n",
    );
    expect(stdout).toContain(
      `✔ Wrote ${String(ENTRY_SKILLS.length)} entry skills to ~/.agents/skills\n`,
    );
  });

  it("rewrites the Claude Code plugin and has Claude Code update it", async () => {
    await mkdir(join(home, "harness/claude/fctry/.claude-plugin"), { recursive: true });
    await writeFile(join(home, "harness/claude/fctry/.claude-plugin/plugin.json"), "{}");
    await mkdir(join(userHome, ".claude/plugins"), { recursive: true });
    await writeFile(
      join(userHome, ".claude/plugins/installed_plugins.json"),
      JSON.stringify({ plugins: { "fctry@fctry": [] } }),
    );
    await fakeCommand("claude");
    await update(io(), SYNC, deps(VERSION));
    expect(await calls()).toEqual([
      "claude plugin marketplace update fctry",
      "claude plugin update fctry@fctry",
    ]);
    expect(
      JSON.parse(
        await readFile(join(home, "harness/claude/fctry/.claude-plugin/plugin.json"), "utf8"),
      ),
    ).toMatchObject({ version: VERSION });
    expect(stdout).toContain(
      `✔ Claude Code: updated the fctry plugin to ${VERSION}; restart Claude Code to load it\n`,
    );
    expect(stdout).not.toContain("No harness");
  });

  it("leaves a daemon of another version running with --no-restart", async () => {
    server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, version: "0.0.1", pid: process.pid, home }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    await writePort(port);
    await update(io(), { install: false, restart: false }, deps(VERSION));
    expect(stdout).toContain(`- Restart the daemon to run ${VERSION}: fctry down && fctry up\n`);
  });
});
