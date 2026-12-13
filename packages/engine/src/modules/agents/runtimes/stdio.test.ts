import { afterEach, describe, expect, it } from "vitest";
import { alive } from "./fixtures/harness.ts";
import { sleep, spawnStdio } from "./stdio.ts";
import type { StdioChild } from "./stdio.ts";

/**
 * An agent that starts a process which inherits its stdout and stderr, writes that process's id
 * and then exits: on EOF (`wait`) or at once (`exit`). The process escapes the agent's process
 * group unless the mode is `group`.
 */
const AGENT = `
const { spawn } = require("node:child_process");
const mode = process.argv.at(-1);
const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
  detached: mode !== "group",
  stdio: ["ignore", "inherit", "inherit"],
});
process.stdout.write(JSON.stringify({ holder: holder.pid }) + "\\n");
if (mode === "wait") process.stdin.on("end", () => process.exit(0)).resume();
else process.exit(0);
`;

/** A stop of a child whose `exit` already settled only closes stdin and signals the group. */
const STOP_AFTER_EXIT_MS = 500;

const holders: number[] = [];
afterEach(() => {
  for (const pid of holders.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
});

async function agent(
  mode: "wait" | "exit" | "group",
): Promise<{ child: StdioChild; holder: number }> {
  const seen = Promise.withResolvers<number>();
  const child = await spawnStdio(
    [process.execPath, "-e", AGENT, mode],
    process.cwd(),
    process.env,
    {
      record: (value) => {
        if (typeof value === "object" && value !== null && "holder" in value) {
          seen.resolve(Number(value.holder));
        }
      },
      malformed: () => undefined,
    },
  );
  const holder = await seen.promise;
  holders.push(holder);
  return { child, holder };
}

/** Polls: a killed process outside fctry's children announces nothing fctry could await. */
async function gone(pid: number): Promise<boolean> {
  const end = Date.now() + 5_000;
  while (alive(pid)) {
    if (Date.now() > end) return false;
    await sleep(20);
  }
  return true;
}

describe.skipIf(process.platform === "win32")("spawnStdio", () => {
  it("stops within its deadline when a process outside the group holds the pipes", async () => {
    const { child, holder } = await agent("wait");
    const begun = Date.now();
    const exit = await child.stop();
    expect(Date.now() - begun).toBeLessThan(8_000);
    expect(exit).toEqual({ code: 0, signal: null });
    expect(child.hasExited()).toBe(true);
    // The pipes are released: a write fails instead of waiting on a reader that is gone.
    await expect(child.send({ type: "ping" })).rejects.toThrow(/no longer running/);
    // Outside the agent's group, so not fctry's to kill; it no longer holds fctry up.
    expect(alive(holder)).toBe(true);
  });

  it("reports an exit while a process outside the group still holds the pipes", async () => {
    const { child } = await agent("exit");
    const exit = await child.exited;
    expect(exit).toEqual({ code: 0, signal: null });
    expect(child.hasExited()).toBe(true);
    // A stop after that has nothing left to wait for.
    const begun = Date.now();
    await child.stop();
    expect(Date.now() - begun).toBeLessThan(STOP_AFTER_EXIT_MS);
  });

  it("ends what an exited agent left in its group holding the pipes", async () => {
    const { child, holder } = await agent("group");
    expect(await child.exited).toEqual({ code: 0, signal: null });
    expect(await gone(holder)).toBe(true);
  });
});
