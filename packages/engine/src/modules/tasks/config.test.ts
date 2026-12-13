import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configPath, readConfig, writeConfig } from "./config.ts";

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "fctry-config-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("writeConfig", () => {
  it("changes only the scheduler keys a patch names", async () => {
    await writeConfig(home, { scheduler: { maxConcurrentAgents: 2 } });
    const next = await writeConfig(home, { scheduler: { maxRetries: 3 } });
    expect(next.scheduler).toEqual({ maxConcurrentAgents: 2, maxRetries: 3, autoLaunch: false });
    expect(await readConfig(home)).toEqual(next);
  });

  it("keeps the port, the scheduler and other processes' agents on other changes", async () => {
    await writeFile(
      configPath(home),
      JSON.stringify({
        port: 4791,
        herdr: { enabled: true },
        scheduler: { maxConcurrentAgents: 9, autoLaunch: true },
        agents: {
          "core/build": {
            harness: { worker: "claude" },
            runtime: { worker: { kind: "acp", command: 'claude-agent-acp --label "a b"' } },
          },
        },
      }),
    );
    await writeConfig(home, {
      herdr: { enabled: false },
      agents: { "core/refine": { runtime: { reviewer: { kind: "herdr" } } } },
    });
    const saved = JSON.parse(await readFile(configPath(home), "utf8")) as Record<string, unknown>;
    expect(saved).toMatchObject({
      port: 4791,
      herdr: { enabled: false },
      scheduler: { maxConcurrentAgents: 9, maxRetries: 0, autoLaunch: true },
      agents: {
        "core/build": {
          harness: { worker: "claude" },
          runtime: { worker: { kind: "acp", command: 'claude-agent-acp --label "a b"' } },
        },
        // herdr chosen while it is disabled is kept; launching copies the prompt instead.
        "core/refine": { runtime: { reviewer: { kind: "herdr" } } },
      },
    });
  });

  it("resets a process's runtime by removing its entry and keeps the others", async () => {
    await writeConfig(home, {
      agents: {
        "core/build": { runtime: { worker: { kind: "pi" } } },
        "core/refine": { harness: { worker: "codex" } },
      },
    });
    const next = await writeConfig(home, { agents: { "core/build": null } });
    expect(next.agents).toEqual({ "core/refine": { harness: { worker: "codex" } } });
  });

  it("refuses a config file with a limit out of bounds", async () => {
    await writeFile(configPath(home), JSON.stringify({ scheduler: { maxRetries: 6 } }));
    await expect(readConfig(home)).rejects.toMatchObject({ code: "conflict" });
  });
});
