import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, stat, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import {
  FctryError,
  PROOF_EXTENSIONS,
  PROOF_MAX_BYTES,
  parseSpec,
  type ProofCriterion,
  type Proof,
  type Task,
  type VisualProofKind,
} from "@fctry/core";
import { ensurePrivateDir, requirePrivateFile } from "../../private-files.ts";
import type { Actor, Engine } from "../../types.ts";
import { outputLines, runShell, type ShellOptions } from "./exec.ts";

export type CommandCriterion = Extract<ProofCriterion, { kind: "command" }>;

/** Only unfrozen tasks may skip proofs. A damaged frozen spec must be repaired first. */
export function frozenCriteria(task: Task): ProofCriterion[] {
  if (task.spec_frozen_hash === null) return [];
  const parsed = task.spec_md === null ? null : parseSpec(task.spec_md);
  if (parsed?.ok !== true) {
    throw new FctryError(
      "conflict",
      "The frozen spec is not valid.",
      parsed?.problems ?? ["The task has no spec."],
    );
  }
  return parsed.spec.criteria;
}

/** Inserts a proof row and its `proof.recorded` event in one transaction. */
function recordProof(
  engine: Engine,
  task: Task,
  actor: Actor,
  proof: Omit<Proof, "id" | "createdAt"> & { id?: string },
): Proof {
  return engine.store.transaction(() => {
    const row = engine.store.proofs.insert(proof);
    engine.emit({
      projectId: task.project_id,
      taskId: task.id,
      type: "proof.recorded",
      actor,
      data: { proofId: row.id, criterionId: row.criterionId, kind: row.kind, passed: row.passed },
    });
    return row;
  });
}

export interface CommandProofResult {
  proof: Proof;
  timedOut: boolean;
  /** Why it failed, one line; null when it passed. */
  failure: string | null;
}

/** `<home>/<root>/<taskId>/`, created or restricted to the owner (0700). */
function taskDir(engine: Engine, root: "transcripts" | "artifacts", taskId: string): void {
  ensurePrivateDir(join(engine.home, root));
  ensurePrivateDir(join(engine.home, root, taskId));
}

/**
 * Runs a command criterion the way a gate check runs, writes the transcript to
 * `transcripts/<taskId>/<proofId>.txt` and stores the proof. It passes when the exit code is the
 * expected one and, with a regex, the ANSI-stripped transcript matches it (flag `m`).
 */
export async function runCommandProof(
  engine: Engine,
  task: Task,
  criterion: CommandCriterion,
  changeKey: string | null,
  actor: Actor,
  shell: Omit<ShellOptions, "onOutput">,
): Promise<CommandProofResult> {
  const chunks: string[] = [];
  const result = await runShell(criterion.command, {
    ...shell,
    onOutput: (chunk) => chunks.push(chunk),
  });
  const transcript = chunks.join("");
  const id = randomUUID();
  const transcriptPath = join("transcripts", task.id, `${id}.txt`);
  taskDir(engine, "transcripts", task.id);
  // A fresh name: `wx` never follows or truncates whatever might already be there.
  await writeFile(join(engine.home, transcriptPath), transcript, { mode: 0o600, flag: "wx" });

  let failure: string | null = null;
  if (result.timedOut) {
    failure = `${criterion.id} did not finish`;
  } else if (result.code !== criterion.expectExit) {
    failure = `${criterion.id} exited ${String(result.code)}, expected ${String(criterion.expectExit)}`;
  } else if (criterion.expectOutput !== null) {
    try {
      const pattern = new RegExp(criterion.expectOutput, "m");
      if (!pattern.test(outputLines(transcript).join("\n"))) {
        failure = `${criterion.id} output does not match \`${criterion.expectOutput}\``;
      }
    } catch (error) {
      failure = `${criterion.id} has an invalid regex: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  const proof = recordProof(engine, task, actor, {
    id,
    taskId: task.id,
    criterionId: criterion.id,
    kind: "command",
    claim: criterion.claim,
    command: criterion.command,
    expectExit: criterion.expectExit,
    expectOutput: criterion.expectOutput,
    exitCode: result.code,
    passed: failure === null,
    transcriptPath,
    artifactPath: null,
    mime: null,
    caption: null,
    changeKey,
  });
  return { proof, timedOut: result.timedOut, failure };
}

const MIME: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};

export interface AttachInput {
  criterion?: string | undefined;
  kind: VisualProofKind;
  path: string;
  caption?: string | undefined;
}

/**
 * Copies a screenshot or video into `artifacts/<taskId>/<sha256>.<ext>` and stores a passed proof
 * at the current change key.
 */
export async function attachProof(
  engine: Engine,
  task: Task,
  input: AttachInput,
  changeKey: string | null,
  actor: Actor,
): Promise<Proof> {
  const ext = extname(input.path).slice(1).toLowerCase();
  const allowed = PROOF_EXTENSIONS[input.kind];
  if (!allowed.includes(ext)) {
    throw new FctryError(
      "invalid_input",
      `path: a ${input.kind} must be one of ${allowed.join(", ")}`,
    );
  }
  let size: number;
  try {
    const info = await stat(input.path);
    if (!info.isFile()) throw new FctryError("invalid_input", "path: is not a file");
    size = info.size;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new FctryError("not_found", `No file at ${input.path}`);
    }
    throw error;
  }
  if (size > PROOF_MAX_BYTES) {
    throw new FctryError("invalid_input", "path: the file is larger than 200 MB");
  }
  let claim: string | null = null;
  if (input.criterion !== undefined) {
    const criterion = frozenCriteria(task).find((c) => c.id === input.criterion);
    if (criterion?.kind !== input.kind) {
      throw new FctryError(
        "invalid_input",
        `criterion: ${input.criterion} is not a ${input.kind} criterion of the frozen spec`,
      );
    }
    claim = criterion.claim;
  }

  const hash = createHash("sha256");
  for await (const chunk of createReadStream(input.path)) hash.update(chunk as Buffer);
  const sha = hash.digest("hex");
  const artifactPath = join("artifacts", task.id, `${sha}.${ext}`);
  taskDir(engine, "artifacts", task.id);
  const target = join(engine.home, artifactPath);
  // The same content may be attached again: overwrite only a private regular file, never a link,
  // and take away the source's mode, which `copyFile` keeps.
  requirePrivateFile(target);
  await copyFile(input.path, target);
  requirePrivateFile(target);

  return recordProof(engine, task, actor, {
    taskId: task.id,
    criterionId: input.criterion ?? null,
    kind: input.kind,
    claim,
    command: null,
    expectExit: null,
    expectOutput: null,
    exitCode: null,
    passed: true,
    transcriptPath: null,
    artifactPath,
    mime: MIME[ext] ?? null,
    caption: input.caption ?? null,
    changeKey,
  });
}
