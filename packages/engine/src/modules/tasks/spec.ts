import { FctryError, criteriaSection, freezeHash, isHuman, sha256Hex, stageOf } from "@fctry/core";
import type { SpecView, Task } from "@fctry/core";
import { load, parsedSpec } from "../../flow.ts";
import type { Handler } from "../../types.ts";
import { handle } from "./handle.ts";

export function specView(task: Task): SpecView {
  const parsed = parsedSpec(task);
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
      if (baseHash !== undefined && baseHash !== specView(task).hash) {
        throw new FctryError(
          "conflict",
          "The spec changed since it was loaded. Reload it and apply your edit again.",
        );
      }
      // What waits for, or has, a human's approval is the human's to change.
      const stage = stageOf(process, task.stage);
      if (stage?.driver === "human" && !isHuman(actor)) {
        throw new FctryError(
          "forbidden_actor",
          `${task.id} waits for a human in ${stage.title}; only a human changes its spec there.`,
        );
      }
      const hash = freezeHash(criteriaSection(markdown) ?? "");
      const changesFrozen = task.spec_frozen_hash !== null && hash !== task.spec_frozen_hash;
      if (changesFrozen && criteriaChanged === undefined) {
        throw new FctryError("conflict", "Proof criteria are frozen");
      }
      if (changesFrozen && !isHuman(actor)) {
        throw new FctryError("forbidden_actor", "Only a human can change frozen proof criteria.");
      }
      let after = engine.store.tasks.update(id, { spec_md: markdown });
      const view = specView(after);
      if (changesFrozen) {
        after = engine.store.tasks.update(id, {
          spec_frozen_hash: hash,
          spec_frozen_at: new Date().toISOString(),
        });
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
        data: { valid: view.valid },
      });
      return specView(after);
    }),
  ),
  handle("spec.freeze", ({ id }, { engine, actor }) =>
    engine.store.transaction(() => {
      const { task } = load(engine, id);
      const parsed = parsedSpec(task);
      if (parsed === null) throw new FctryError("conflict", "The task has no spec.");
      if (!parsed.ok) {
        throw new FctryError("conflict", "The spec is not valid.", parsed.problems);
      }
      const hash = freezeHash(parsed.spec.criteriaSection);
      if (task.spec_frozen_hash === hash) return specView(task);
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
      return specView(after);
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
