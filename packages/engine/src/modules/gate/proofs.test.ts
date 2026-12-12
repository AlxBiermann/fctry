import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Task } from "@fctry/core";
import { fixture, type Fixture } from "../tasks/test-helpers.ts";
import { attachProof, runCommandProof } from "./proofs.ts";

const mode = (path: string): number => statSync(path).mode & 0o777;

let f: Fixture;
let task: Task;

beforeEach(async () => {
  f = await fixture();
  await f.call("project.add", { path: f.repo });
  const { id } = await f.call<{ id: string }>("task.create", {
    project: "demo",
    kind: "build",
    title: "Modes",
  });
  const row = f.engine.store.tasks.get(id);
  if (row === null) throw new Error("no task");
  task = row;
});

afterEach(async () => {
  await f.cleanup();
});

describe.skipIf(process.platform === "win32")("proof files", () => {
  it("writes a transcript only its owner can read, also below a widened task directory", async () => {
    mkdirSync(join(f.home, "transcripts", task.id), { mode: 0o755 });
    chmodSync(join(f.home, "transcripts", task.id), 0o755);
    const { proof } = await runCommandProof(
      f.engine,
      task,
      {
        id: "P1",
        kind: "command",
        claim: "says hi",
        command: "echo hi",
        expectExit: 0,
        expectOutput: null,
      },
      null,
      "agent",
      {
        cwd: f.repo,
        env: { PATH: process.env.PATH ?? "" },
        deadline: Date.now() + 10_000,
        children: new Set(),
      },
    );
    const file = join(f.home, proof.transcriptPath ?? "");
    expect(readFileSync(file, "utf8")).toBe("hi\n");
    expect(mode(file)).toBe(0o600);
    expect(mode(join(f.home, "transcripts", task.id))).toBe(0o700);
  });

  it("copies an artifact as 0600 whatever the source mode, and never writes through a link", async () => {
    const source = join(f.root, "shot.png");
    writeFileSync(source, "image");
    chmodSync(source, 0o644);
    const proof = await attachProof(
      f.engine,
      task,
      { kind: "screenshot", path: source },
      null,
      "agent",
    );
    const file = join(f.home, proof.artifactPath ?? "");
    expect(readFileSync(file, "utf8")).toBe("image");
    expect(mode(file)).toBe(0o600);
    expect(mode(join(f.home, "artifacts", task.id))).toBe(0o700);
    expect(mode(source)).toBe(0o644);

    // A link planted where the same content would go is refused, its target left alone.
    const other = join(f.root, "other.png");
    writeFileSync(other, "image 2");
    chmodSync(other, 0o644);
    const victim = join(f.root, "victim.txt");
    writeFileSync(victim, "keep");
    chmodSync(victim, 0o644);
    const again = await attachProof(
      f.engine,
      task,
      { kind: "screenshot", path: other },
      null,
      "agent",
    );
    const planted = join(f.home, again.artifactPath ?? "");
    rmSync(planted);
    symlinkSync(victim, planted);
    await expect(
      attachProof(f.engine, task, { kind: "screenshot", path: other }, null, "agent"),
    ).rejects.toThrow();
    expect(readFileSync(victim, "utf8")).toBe("keep");
    expect(mode(victim)).toBe(0o644);
  });
});
