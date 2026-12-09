import type { LampState, Proof, ProofCriterion, ProofList } from "@fctry/core";

export interface CriterionStatus {
  criterion: ProofCriterion;
  /** Proofs of this criterion, newest first. */
  proofs: Proof[];
  /** `ok` proven at the current change, `fail` failed at it, `wait` unproven or stale. */
  state: LampState;
  /** The newest proof was recorded at an earlier change key. */
  stale: boolean;
}

/** How each frozen criterion stands against the current change key. */
export function criterionStatuses(list: ProofList): CriterionStatus[] {
  return list.criteria.map((criterion) => {
    const proofs = list.proofs.filter((proof) => proof.criterionId === criterion.id);
    const current = proofs.filter((proof) => proof.changeKey === list.changeKey);
    const latest = proofs[0];
    if (latest === undefined) return { criterion, proofs, state: "wait", stale: false };
    if (criterion.kind === "command") {
      const now = current[0];
      if (now === undefined) return { criterion, proofs, state: "wait", stale: true };
      return { criterion, proofs, state: now.passed ? "ok" : "fail", stale: false };
    }
    const shown = current.some((proof) => proof.kind === criterion.kind && proof.passed);
    return shown
      ? { criterion, proofs, state: "ok", stale: false }
      : { criterion, proofs, state: "wait", stale: true };
  });
}
