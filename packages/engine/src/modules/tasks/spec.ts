import {
  FctryError,
  freezeHash,
  isHuman,
  parseSpec,
  sha256Hex,
  stageOf,
  withoutCriterion,
} from "@fctry/core";
import type { SpecParseResult, SpecView, Task } from "@fctry/core";
import { load, parsedSpec } from "../../flow.ts";
import type { Handler } from "../../types.ts";
import { deleteProofs, removeProofFiles, requireProofsEditable } from "../gate/proofs.ts";
import { handle } from "./handle.ts";

const SPEC_CHANGED = "The spec changed since it was loaded. Reload it and apply your edit again.";

function hashForFreeze(parsed: SpecParseResult | null): string {
  if (parsed === null) throw new FctryError("conflict", "The task has no spec.");
  if (!parsed.ok) throw new FctryError("conflict", "The spec is not valid.", parsed.problems);
  return freezeHash(parsed.spec.criteriaSection);
}

function specView(task: Task, parsed = parsedSpec(task)): SpecView {
  return {
    taskId: task.id,
    markdown: task.spec_md,
    hash: task.spec_md === null ? null : sha256Hex(task.spec_md),
    valid: parsed?.ok === true,
    problems: parsed === null ? ["The task has no spec."] : parsed.ok ? [] : parsed.problems,
    spec: parsed?.ok === true ? parsed.spec : null,
    frozenHash: task.spec_frozen_hash,
    frozenAt: task.spec_frozen_at,
  };
}

export const specHandlers: [string, Handler][] = [
  handle("spec.get", ({ id }, { engine }) => specView(load(engine, id).task)),
  handle("spec.set", ({ id, markdown, criteriaChanged, baseHash }, { engine, actor }) =>
    engine.store.transaction(() => {
      const { task, process } = load(engine, id);
      const currentHash = task.spec_md === null ? null : sha256Hex(task.spec_md);
      if (baseHash !== undefined && baseHash !== currentHash) {
        throw new FctryError("conflict", SPEC_CHANGED);
      }
      // What waits for, or has, a human's approval is the human's to change.
      const stage = stageOf(process, task.stage);
      if (stage?.driver === "human" && !isHuman(actor)) {
        throw new FctryError(
          "forbidden_actor",
          `${task.id} waits for a human in ${stage.title}; only a human changes its spec there.`,
        );
      }
      const parsed = parseSpec(markdown);
      const hash = task.spec_frozen_hash === null ? null : hashForFreeze(parsed);
      const changesFrozen = hash !== null && hash !== task.spec_frozen_hash;
      if (changesFrozen && criteriaChanged === undefined) {
        throw new FctryError("conflict", "Proof criteria are frozen");
      }
      if (changesFrozen && !isHuman(actor)) {
        throw new FctryError("forbidden_actor", "Only a human can change frozen proof criteria.");
      }
      const after = engine.store.tasks.update(id, {
        spec_md: markdown,
        ...(changesFrozen
          ? { spec_frozen_hash: hash, spec_frozen_at: new Date().toISOString() }
          : {}),
      });
      if (changesFrozen) {
        engine.emit({
          projectId: after.project_id,
          taskId: id,
          type: "spec.criteria_changed",
          actor,
          data: { reason: criteriaChanged ?? "", hash },
        });
      }
      engine.emit({
        projectId: after.project_id,
        taskId: id,
        type: "spec.updated",
        actor,
        data: { valid: parsed.ok },
      });
      return specView(after, parsed);
    }),
  ),
  handle(
    "spec.remove-criterion",
    ({ id, criterion, reason, baseHash, proofIds }, { engine, actor }) => {
      const { task, view, removed } = engine.store.transaction(() => {
        const { task } = load(engine, id);
        requireProofsEditable(engine, task);
        if (task.spec_md === null) throw new FctryError("conflict", "The task has no spec.");
        if (baseHash !== undefined && baseHash !== sha256Hex(task.spec_md)) {
          throw new FctryError("conflict", SPEC_CHANGED);
        }
        const parsed = parseSpec(task.spec_md);
        if (!parsed.ok) {
          throw new FctryError(
            "conflict",
            "The spec is not valid. Correct it in the editor first.",
            parsed.problems,
          );
        }
        if (!parsed.spec.criteria.some((candidate) => candidate.id === criterion)) {
          throw new FctryError("not_found", `${task.id} has no proof criterion ${criterion}.`);
        }
        if (parsed.spec.criteria.length === 1) {
          throw new FctryError(
            "conflict",
            `${criterion} is the last proof criterion of ${task.id}, and a spec needs at least one. Replace it in the spec instead.`,
          );
        }
        const frozen = task.spec_frozen_hash !== null;
        if (frozen && reason === undefined) {
          throw new FctryError("conflict", "Proof criteria are frozen", [
            `Say why ${criterion} cannot be proven.`,
          ]);
        }
        const proofs = engine.store.proofs
          .listByTask(task.id)
          .filter((proof) => proof.criterionId === criterion);
        if (proofIds !== undefined) {
          const confirmed = new Set(proofIds);
          if (
            confirmed.size !== proofs.length ||
            proofs.some((proof) => !confirmed.has(proof.id))
          ) {
            throw new FctryError(
              "conflict",
              `The proofs of ${criterion} changed. Close this dialog and check the proofs before removing it.`,
            );
          }
        }
        const markdown = withoutCriterion(task.spec_md, criterion);
        if (markdown === null) {
          throw new FctryError("internal", `${criterion} was parsed but its line was not found.`);
        }
        // One line less of a valid spec with two criteria or more: still valid.
        const after = parseSpec(markdown);
        const hash = frozen ? hashForFreeze(after) : null;
        const updated = engine.store.tasks.update(task.id, {
          spec_md: markdown,
          ...(hash === null
            ? {}
            : { spec_frozen_hash: hash, spec_frozen_at: new Date().toISOString() }),
        });
        // Its proofs go with it: a later criterion with the same id must not count them.
        const why = reason === undefined ? "." : `: ${reason}`;
        deleteProofs(engine, task, proofs, actor, `The criterion was removed${why}`);
        if (hash !== null) {
          engine.emit({
            projectId: task.project_id,
            taskId: task.id,
            type: "spec.criteria_changed",
            actor,
            data: { reason: `Removed ${criterion}${why}`, hash },
          });
        }
        engine.emit({
          projectId: task.project_id,
          taskId: task.id,
          type: "spec.updated",
          actor,
          data: { valid: after.ok },
        });
        return { task, view: specView(updated, after), removed: proofs };
      });
      removeProofFiles(engine, task, removed);
      return view;
    },
  ),
  handle("spec.freeze", ({ id }, { engine, actor }) =>
    engine.store.transaction(() => {
      const { task } = load(engine, id);
      const parsed = parsedSpec(task);
      const hash = hashForFreeze(parsed);
      if (task.spec_frozen_hash === hash) return specView(task, parsed);
      if (task.spec_frozen_hash !== null) {
        throw new FctryError("conflict", "Proof criteria are frozen");
      }
      const after = engine.store.tasks.update(id, {
        spec_frozen_hash: hash,
        spec_frozen_at: new Date().toISOString(),
      });
      engine.emit({
        projectId: after.project_id,
        taskId: id,
        type: "spec.frozen",
        actor,
        data: { hash },
      });
      return specView(after, parsed);
    }),
  ),
  handle("decision.add", (input, { engine, actor }) =>
    engine.store.transaction(() => {
      const { task } = load(engine, input.id);
      if (input.kind === "adr" && (input.ref ?? "").trim() === "") {
        throw new FctryError("invalid_input", "ref: an ADR needs its path");
      }
      const decision = engine.store.decisions.insert({
        taskId: task.id,
        kind: input.kind,
        question: input.question ?? null,
        answer: input.answer,
        recommended: null,
        ref: input.ref ?? null,
      });
      engine.emit({
        projectId: task.project_id,
        taskId: task.id,
        type: "decision.added",
        actor,
        data: { decisionId: decision.id, kind: decision.kind },
      });
      return decision;
    }),
  ),
  handle("decision.ask", ({ id, question, recommended }, { engine, actor }) =>
    engine.store.transaction(() => {
      const { task } = load(engine, id);
      if (task.status === "done" || task.status === "cancelled") {
        throw new FctryError("conflict", `Task is ${task.status}. No question can be asked.`);
      }
      const decision = engine.store.decisions.insert({
        taskId: task.id,
        kind: "decision",
        question,
        answer: null,
        recommended: recommended ?? null,
        ref: null,
      });
      engine.emit({
        projectId: task.project_id,
        taskId: task.id,
        type: "decision.asked",
        actor,
        data: { decisionId: decision.id, question },
      });
      return decision;
    }),
  ),
  handle("decision.answer", ({ id, decisionId, answer }, { engine, actor }) =>
    engine.store.transaction(() => {
      const { task } = load(engine, id);
      const open = engine.store.decisions.get(decisionId);
      if (open?.taskId !== task.id) {
        throw new FctryError("not_found", `Question ${decisionId} of ${task.id} not found`);
      }
      if (open.answer !== null) {
        throw new FctryError("conflict", "The question is answered already.");
      }
      const answered = engine.store.decisions.answer(open.id, answer);
      engine.emit({
        projectId: task.project_id,
        taskId: task.id,
        type: "decision.answered",
        actor,
        data: { decisionId: open.id },
      });
      return answered;
    }),
  ),
  handle("decision.list", ({ id }, { engine }) =>
    engine.store.decisions.listByTask(load(engine, id).task.id),
  ),
];
