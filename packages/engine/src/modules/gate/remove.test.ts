import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { criteriaSection, freezeHash, sha256Hex } from "@fctry/core";
import type { Proof, ProofList, SpecView, Task } from "@fctry/core";
import { tasksModule } from "../tasks/index.ts";
import { fixture } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { gateModule } from "./index.ts";

const SPEC = [
  "## Goal",
  "Demo",
  "",
  "## Scope",
  "`src/**`",
  "",
  "## Proof criteria",
  "- **P1** ok file exists: `test -f ok.txt` exits 0",
  "- **P2** (screenshot) the page renders",
  "- **P3** it runs: `true` exits 0",
  "",
  "## Decisions",
  "- **P3** looks like a criterion but is a decision: `true` exits 0",
  "",
].join("\n");

let f: Fixture;
let id: string;
let png: string;

beforeEach(async () => {
  f = await fixture([tasksModule, gateModule]);
  await f.call("project.add", { path: f.repo });
  ({ id } = await f.call<{ id: string }>("task.create", {
    project: "demo",
    kind: "build",
    title: "Demo",
    spec: SPEC,
  }));
  await f.call("spec.freeze", { id });
  png = join(f.root, "shot.png");
  writeFileSync(png, "png bytes");
});

afterEach(async () => {
  await f.cleanup();
});

function task(): Task {
  const row = f.engine.store.tasks.get(id);
  if (row === null) throw new Error(`no task ${id}`);
  return row;
}

function eventsOf(type: string) {
  return f.engine.store.events.listByTask(id).filter((event) => event.type === type);
}

describe("proof.remove", () => {
  it("removes one proof for a human, and its file once no other proof names it", async () => {
    const forP2 = await f.call<Proof>("proof.attach", {
      id,
      criterion: "P2",
      kind: "screenshot",
      path: png,
    });
    const loose = await f.call<Proof>("proof.attach", { id, kind: "screenshot", path: png });
    const run = await f.call<Proof>("proof.run", { id, criterion: "P1" });
    const artifact = join(f.home, forP2.artifactPath ?? "");
    expect(loose.artifactPath).toBe(forP2.artifactPath);

    await expect(f.call("proof.remove", { id, proof: forP2.id }, "agent")).rejects.toMatchObject({
      code: "forbidden_actor",
    });

    await f.call("proof.remove", { id, proof: forP2.id, reason: "wrong page" }, "ui");
    // The loose attachment is the same file: it stays.
    expect(existsSync(artifact)).toBe(true);
    await f.call("proof.remove", { id, proof: loose.id }, "ui");
    expect(existsSync(artifact)).toBe(false);

    const list = await f.call<ProofList>("proof.list", { id });
    expect(list.proofs.map((proof) => proof.id)).toEqual([run.id]);
    expect(eventsOf("proof.removed").map((event) => event.data)).toEqual([
      {
        proofId: forP2.id,
        criterionId: "P2",
        kind: "screenshot",
        passed: true,
        reason: "wrong page",
      },
      { proofId: loose.id, criterionId: null, kind: "screenshot", passed: true, reason: null },
    ]);
    await expect(f.call("proof.remove", { id, proof: loose.id }, "ui")).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("keeps a criterion until a standalone proof has finished writing", async () => {
    const write = f.call<Proof>("proof.run", { id, criterion: "P3" });
    const input = { id, criterion: "P3", reason: "out of scope" };
    await expect(f.call("spec.remove-criterion", input, "ui")).rejects.toMatchObject({
      code: "conflict",
      message: `A proof of ${id} is being recorded. Wait for it to finish, then try again.`,
    });
    const proof = await write;
    await f.call("spec.remove-criterion", input, "ui");
    expect(f.engine.store.proofs.get(proof.id)).toBeNull();
  });

  it("keeps the record of a done task and of a running gate", async () => {
    const proof = await f.call<Proof>("proof.attach", { id, kind: "screenshot", path: png });
    f.engine.store.gateRuns.insert({
      taskId: id,
      trigger: "command",
      finishedAt: null,
      changeKey: null,
      head: null,
      configSha: null,
      green: null,
      checks: [],
      report: null,
    });
    await expect(f.call("proof.remove", { id, proof: proof.id }, "ui")).rejects.toMatchObject({
      code: "conflict",
      message: `A gate run of ${id} is going. Wait for it to finish, then try again.`,
    });
    f.engine.store.tasks.update(id, { status: "done" });
    await expect(f.call("proof.remove", { id, proof: proof.id }, "ui")).rejects.toMatchObject({
      code: "conflict",
      message: `${id} is done. Its proofs and proof criteria stay as they are.`,
    });
    expect(f.engine.store.proofs.get(proof.id)).not.toBeNull();
  });

  it("never deletes through a linked task directory, and reports the file it left", async () => {
    const outside = join(f.root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "x.txt"), "keep me");
    symlinkSync(outside, join(f.home, "transcripts", id));
    const proof = f.engine.store.proofs.insert({
      taskId: id,
      criterionId: "P1",
      kind: "command",
      claim: "ok file exists",
      command: "test -f ok.txt",
      expectExit: 0,
      expectOutput: null,
      exitCode: 0,
      passed: true,
      transcriptPath: join("transcripts", id, "x.txt"),
      artifactPath: null,
      mime: null,
      caption: null,
      changeKey: null,
    });

    const removed = await f.call<Proof>("proof.remove", { id, proof: proof.id }, "ui");
    expect(removed.id).toBe(proof.id);
    expect(f.engine.store.proofs.get(proof.id)).toBeNull();
    expect(existsSync(join(outside, "x.txt"))).toBe(true);
    expect(f.engine.store.errors.list().map((error) => error.message)).toEqual([
      expect.stringContaining(`Proof ${proof.id} was removed, but its file stays:`),
    ]);
  });
});

describe("spec.remove-criterion", () => {
  it("refuses to delete an unseen attachment even if the spec and proof count are unchanged", async () => {
    const input = { id, criterion: "P2", kind: "screenshot", path: png };
    const previous = await f.call<Proof>("proof.attach", input);
    await f.call("proof.remove", { id, proof: previous.id }, "ui");
    const replacement = await f.call<Proof>("proof.attach", input);
    for (const proofIds of [[], [previous.id]]) {
      await expect(
        f.call(
          "spec.remove-criterion",
          { id, criterion: "P2", reason: "no device", proofIds },
          "ui",
        ),
      ).rejects.toMatchObject({ code: "conflict" });
    }
    expect(f.engine.store.proofs.get(replacement.id)).not.toBeNull();
    expect(existsSync(join(f.home, replacement.artifactPath ?? ""))).toBe(true);
    expect(task().spec_md).toBe(SPEC);
    await f.call(
      "spec.remove-criterion",
      { id, criterion: "P2", reason: "no device", proofIds: [replacement.id] },
      "ui",
    );
    expect(f.engine.store.proofs.get(replacement.id)).toBeNull();
  });

  it("removes a frozen criterion with its proofs and freezes the rest again", async () => {
    const shot = await f.call<Proof>("proof.attach", {
      id,
      criterion: "P2",
      kind: "screenshot",
      path: png,
    });
    const ran = await f.call<Proof>("proof.run", { id, criterion: "P3" });
    const transcript = join(f.home, ran.transcriptPath ?? "");
    expect(existsSync(transcript)).toBe(true);
    const loaded = await f.call<SpecView>("spec.get", { id });

    await expect(
      f.call("spec.remove-criterion", { id, criterion: "P3", reason: "no CI" }, "agent"),
    ).rejects.toMatchObject({ code: "forbidden_actor" });
    await expect(
      f.call("spec.remove-criterion", { id, criterion: "P3" }, "ui"),
    ).rejects.toMatchObject({ code: "conflict", message: "Proof criteria are frozen" });
    await expect(
      f.call(
        "spec.remove-criterion",
        { id, criterion: "P3", reason: "no CI", baseHash: sha256Hex("older") },
        "ui",
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      f.call("spec.remove-criterion", { id, criterion: "P9", reason: "no CI" }, "ui"),
    ).rejects.toMatchObject({ code: "not_found" });

    const view = await f.call<SpecView>(
      "spec.remove-criterion",
      { id, criterion: "P3", reason: "no CI", baseHash: loaded.hash },
      "ui",
    );
    const markdown = SPEC.replace("- **P3** it runs: `true` exits 0\n", "");
    expect(view.markdown).toBe(markdown);
    expect(view.spec?.criteria.map((criterion) => criterion.id)).toEqual(["P1", "P2"]);
    expect(task().spec_frozen_hash).toBe(freezeHash(criteriaSection(markdown) ?? ""));
    expect(view.frozenHash).toBe(task().spec_frozen_hash);

    const list = await f.call<ProofList>("proof.list", { id });
    expect(list.proofs.map((proof) => proof.id)).toEqual([shot.id]);
    expect(existsSync(transcript)).toBe(false);
    expect(eventsOf("spec.criteria_changed").at(-1)?.data).toMatchObject({
      reason: "Removed P3: no CI",
      hash: task().spec_frozen_hash,
    });
    expect(eventsOf("proof.removed").map((event) => event.data)).toEqual([
      {
        proofId: ran.id,
        criterionId: "P3",
        kind: "command",
        passed: true,
        reason: "The criterion was removed: no CI",
      },
    ]);
  });

  it("refuses the last criterion", async () => {
    await f.call("spec.remove-criterion", { id, criterion: "P1", reason: "x" }, "ui");
    await f.call("spec.remove-criterion", { id, criterion: "P3", reason: "x" }, "ui");
    await expect(
      f.call("spec.remove-criterion", { id, criterion: "P2", reason: "x" }, "ui"),
    ).rejects.toMatchObject({
      code: "conflict",
      message: `P2 is the last proof criterion of ${id}, and a spec needs at least one. Replace it in the spec instead.`,
    });
    expect(task().spec_md).toContain("**P2**");
  });
});
