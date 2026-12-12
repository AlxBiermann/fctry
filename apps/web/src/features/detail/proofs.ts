import {
  passingProof,
  type LampState,
  type Proof,
  type ProofCriterion,
  type ProofList,
} from "@fctry/core";

export interface CriterionStatus {
  criterion: ProofCriterion;
  /** Proofs of this criterion, newest first. */
  proofs: Proof[];
  /** `ok` proven at the current change, `fail` failed at it, `wait` unproven or stale. */
  state: LampState;
  /** The command attempt behind the lamp, or the latest stale attempt for reference. */
  commandProof: Proof | undefined;
  /** Proofs exist, but none at the current change. */
  stale: boolean;
}

/** How each frozen criterion stands against the current change key. */
export function criterionStatuses(list: ProofList): CriterionStatus[] {
  return list.criteria.map((criterion) => {
    const proofs = list.proofs.filter(
      (proof) => proof.criterionId === criterion.id && proof.kind === criterion.kind,
    );
    const current =
      list.changeKey === null
        ? undefined
        : proofs.find((proof) => proof.changeKey === list.changeKey);
    const passed = passingProof(criterion, proofs, list.changeKey);
    const command = criterion.kind === "command";
    return {
      criterion,
      proofs,
      commandProof: command ? (current ?? proofs[0]) : undefined,
      state: passed ? "ok" : command && current !== undefined ? "fail" : "wait",
      stale: proofs.length > 0 && current === undefined,
    };
  });
}
