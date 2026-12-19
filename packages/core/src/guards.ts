import { MUST_RESOLVE } from "./enums.ts";
import { isHuman } from "./ids.ts";
import type { GuardContext, GuardResult } from "./plugin-api.ts";
import type { BuiltinGuard } from "./schemas/process.ts";
import type { Proof } from "./schemas/proof.ts";
import type { ProofCriterion } from "./schemas/spec.ts";

/** The reason of every guard that needs a change key on a task without a worktree. */
export const NO_WORKTREE_REASON = "task has no worktree";

const OK: GuardResult = { ok: true };

function fail(reason: string): GuardResult {
  return { ok: false, reason };
}

/** `a, b and c` */
function list(items: readonly string[]): string {
  return items.length <= 1
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`;
}

function specValid(ctx: GuardContext): GuardResult {
  if (ctx.spec === null) return fail("The task has no spec.");
  if (ctx.spec.ok) return OK;
  return fail(`The spec is not valid: ${ctx.spec.problems.join("; ")}.`);
}

function specFrozen(ctx: GuardContext): GuardResult {
  return ctx.task.spec_frozen_hash === null ? fail("The spec is not frozen.") : OK;
}

function worktreePresent(ctx: GuardContext): GuardResult {
  return ctx.task.worktree_path === null ? fail(NO_WORKTREE_REASON) : OK;
}

function gateGreen(ctx: GuardContext): GuardResult {
  if (ctx.changeKey === null) return fail(NO_WORKTREE_REASON);
  const gate = ctx.gate;
  if (gate === null) return fail("No gate has run.");
  if (gate.green === null) return fail("The gate is still running.");
  if (!gate.green) {
    const failed = gate.checks.filter((check) => check.status === "fail").map((check) => check.id);
    return fail(`The gate is red: ${failed.join(", ")}.`);
  }
  if (gate.changeKey !== ctx.changeKey) return fail("The green gate ran on an earlier change.");
  return OK;
}

/**
 * Proofs are newest first. Only the latest command attempt at this change counts; any passing
 * attachment of the requested kind counts. Without a worktree there is no current change.
 */
export function passingProof(
  criterion: ProofCriterion,
  proofs: readonly Proof[],
  changeKey: string | null,
): boolean {
  if (changeKey === null) return false;
  for (const proof of proofs) {
    if (
      proof.criterionId !== criterion.id ||
      proof.kind !== criterion.kind ||
      proof.changeKey !== changeKey
    ) {
      continue;
    }
    if (criterion.kind === "command" || proof.passed) return proof.passed;
  }
  return false;
}

function proofsComplete(ctx: GuardContext): GuardResult {
  if (ctx.changeKey === null) return fail(NO_WORKTREE_REASON);
  if (ctx.task.spec_frozen_hash !== null && ctx.spec?.ok !== true) return specValid(ctx);
  const missing = ctx.criteria
    .filter((criterion) => !passingProof(criterion, ctx.proofs, ctx.changeKey))
    .map((criterion) => criterion.id);
  if (missing.length === 0) return OK;
  return fail(
    `${list(missing)} ${missing.length === 1 ? "has" : "have"} no passing proof at the current change.`,
  );
}

function reviewSubmitted(ctx: GuardContext): GuardResult {
  return ctx.reviews.length === 0 ? fail("No review has been submitted.") : OK;
}

function reviewApproved(ctx: GuardContext): GuardResult {
  if (ctx.changeKey === null) return fail(NO_WORKTREE_REASON);
  const latest = ctx.reviews.at(-1);
  if (latest === undefined) return fail("No review has been submitted.");
  if (latest.verdict === "approve" && latest.changeKey !== ctx.changeKey) {
    return fail("The approval is for an earlier change.");
  }
  const open = ctx.reviews
    .flatMap((review) => review.findings)
    .filter((finding) => MUST_RESOLVE.includes(finding.severity) && finding.resolution === null)
    .map((finding) => finding.id);
  if (open.length > 0) {
    return fail(
      `Finding${open.length === 1 ? "" : "s"} ${list(open)} ${open.length === 1 ? "has" : "have"} no resolution.`,
    );
  }
  if (latest.verdict !== "approve") {
    return fail(
      "All required findings are resolved, but a reviewer must still approve the current change.",
    );
  }
  return OK;
}

function openFeedback(ctx: GuardContext): number {
  return ctx.feedback.filter((item) => item.resolvedAt === null).length;
}

function feedbackOpen(ctx: GuardContext): GuardResult {
  return openFeedback(ctx) === 0 ? fail("There is no open feedback.") : OK;
}

function feedbackNone(ctx: GuardContext): GuardResult {
  const open = openFeedback(ctx);
  if (open === 0) return OK;
  return fail(
    open === 1
      ? "1 feedback item is still open."
      : `${String(open)} feedback items are still open.`,
  );
}

function prOpen(ctx: GuardContext): GuardResult {
  return ctx.task.pr?.state === "open" ? OK : fail("No pull request is open.");
}

function prMerged(ctx: GuardContext): GuardResult {
  if (ctx.task.pr === null) return fail("The task has no pull request.");
  return ctx.task.pr.state === "merged" ? OK : fail("The pull request is not merged.");
}

/** The reason of a failed `actor.human` guard; the CLI recognises it to explain the refusal. */
export const HUMAN_STEP_REASON = "Only a human can take this step.";

function actorHuman(ctx: GuardContext): GuardResult {
  return isHuman(ctx.actor) ? OK : fail(HUMAN_STEP_REASON);
}

function correctionRuled(ctx: GuardContext): GuardResult {
  return ctx.correctionRule === null ? fail("The correction class has no rule yet.") : OK;
}

/** Every built-in guard, pure over the loaded task context. */
export const BUILTIN_GUARD_FNS: Readonly<Record<BuiltinGuard, (ctx: GuardContext) => GuardResult>> =
  {
    "spec.valid": specValid,
    "spec.frozen": specFrozen,
    "worktree.present": worktreePresent,
    "gate.green": gateGreen,
    "proofs.complete": proofsComplete,
    "review.submitted": reviewSubmitted,
    "review.approved": reviewApproved,
    "feedback.open": feedbackOpen,
    "feedback.none": feedbackNone,
    "pr.open": prOpen,
    "pr.merged": prMerged,
    "actor.human": actorHuman,
    "correction.ruled": correctionRuled,
  };
