import { FctryError, criteriaSection, freezeHash, isHuman } from "@fctry/core";
import type { SpecView, Task } from "@fctry/core";
import { load, parsedSpec } from "../../flow.ts";
import type { Handler } from "../../types.ts";
import { handle } from "./handle.ts";

export function specView(task: Task): SpecView {
  const parsed = parsedSpec(task);
  return {
    taskId: task.id,
    markdown: task.spec_md,
    valid: parsed?.ok === true,
    problems: parsed === null ? ["The task has no spec."] : parsed.ok ? [] : parsed.problems,
    spec: parsed?.ok === true ? parsed.spec : null,
    frozenHash: task.spec_frozen_hash,
    frozenAt: task.spec_frozen_at,
  };
}

export const specHandlers: [string, Handler][] = [
  handle("spec.get", ({ id }, { engine }) => specView(load(engine, id).task)),
  handle("spec.set", ({ id, markdown, criteriaChanged }, { engine, actor }) =>
    engine.store.transaction(() => {
      const { task } = load(engine, id);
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
  handle("decision.list", ({ id }, { engine }) =>
    engine.store.decisions.listByTask(load(engine, id).task.id),
  ),
];
