import { isDeepStrictEqual } from "node:util";
import { FctryError, formatFindingId, stageOf } from "@fctry/core";
import type { Finding, ReviewView, TaskPr } from "@fctry/core";
import {
  STATUS_LABELS,
  afterFeedback,
  afterFindingResolved,
  afterMerged,
  afterReview,
  currentChangeKey,
  enteredStage,
  load,
} from "../../flow.ts";
import type { Engine, Handler } from "../../types.ts";
import { handle } from "./handle.ts";

export function reviewView(engine: Engine, taskId: string): ReviewView {
  const { process } = load(engine, taskId);
  return {
    taskId,
    rounds: engine.store.reviews.listByTask(taskId).reverse(),
    maxRounds: process.limits.maxFixRounds + 1,
  };
}

/**
 * The session must be an open `reviewer` session of this task, started after the task last
 * entered its current stage (compared by event order). Each refusal names the next step.
 */
function checkReviewer(
  engine: Engine,
  taskId: string,
  stageTitle: string,
  sessionId: string,
  enteredEventId: number,
) {
  const session = engine.store.sessions.get(sessionId);
  if (session?.taskId !== taskId || session.endedAt !== null) {
    throw new FctryError(
      "conflict",
      `Session ${sessionId} is unknown or has ended. Start a reviewer session with task_start role reviewer and submit with its sessionId.`,
    );
  }
  if (session.role !== "reviewer") {
    throw new FctryError(
      "forbidden_actor",
      `The author does not review its own work: session ${sessionId} is a worker session.`,
    );
  }
  const started = engine.store.events
    .listByTask(taskId, enteredEventId)
    .some((event) => event.type === "session.started" && event.data.sessionId === sessionId);
  if (!started) {
    throw new FctryError(
      "conflict",
      `Session ${sessionId} started before the task entered ${stageTitle} again. Start a new reviewer session with task_start role reviewer.`,
    );
  }
  return session;
}

function findFinding(engine: Engine, taskId: string, findingId: string) {
  for (const review of engine.store.reviews.listByTask(taskId)) {
    const index = review.findings.findIndex((finding) => finding.id === findingId);
    if (index !== -1) return { review, index };
  }
  throw new FctryError("not_found", `Finding ${findingId} of ${taskId} not found`);
}

export const reviewHandlers: [string, Handler][] = [
  handle("review.submit", async (input, { engine, actor }) => {
    const loaded = load(engine, input.id);
    const { task, process } = loaded;
    if (task.status !== "active") {
      throw new FctryError("conflict", `Task is ${STATUS_LABELS[task.status]}.`);
    }
    const stage = stageOf(process, task.stage);
    if (stage?.role !== "reviewer") {
      throw new FctryError("conflict", `Task is in ${task.stage}, not in a review stage.`);
    }
    const key = await currentChangeKey(task, loaded.project);
    const review = engine.store.transaction(() => {
      const current = load(engine, task.id).task;
      if (current.stage !== task.stage) {
        throw new FctryError("conflict", `Task moved to ${current.stage} meanwhile.`);
      }
      const session = checkReviewer(
        engine,
        task.id,
        stage.title,
        input.sessionId,
        enteredStage(engine, current).eventId,
      );
      const round = engine.store.reviews.listByTask(task.id).length + 1;
      const findings: Finding[] = input.findings.map((finding, index) => ({
        ...finding,
        id: formatFindingId(round, index + 1),
        resolution: null,
        post: null,
      }));
      const inserted = engine.store.reviews.insert({
        taskId: task.id,
        round,
        sessionId: session.id,
        reviewer: session.agentLabel ?? actor,
        verdict: input.verdict,
        changeKey: key,
        findings,
      });
      engine.emit({
        projectId: task.project_id,
        taskId: task.id,
        type: "review.submitted",
        actor,
        data: { reviewId: inserted.id, round, verdict: inserted.verdict, sessionId: session.id },
      });
      return inserted;
    });
    await afterReview(engine, task.id, review.verdict, actor);
    return review;
  }),
  handle("review.resolve", async ({ id, finding, resolution }, { engine, actor }) => {
    const resolved = engine.store.transaction(() => {
      const { task } = load(engine, id);
      const { review, index } = findFinding(engine, task.id, finding);
      const findings = review.findings.map((item, at) =>
        at === index ? { ...item, resolution } : item,
      );
      engine.store.reviews.updateFindings(review.id, findings);
      engine.emit({
        projectId: task.project_id,
        taskId: task.id,
        type: "finding.resolved",
        actor,
        data: { findingId: finding, resolution },
      });
      const answered = findings[index];
      if (answered === undefined) throw new FctryError("not_found", `Finding ${finding} not found`);
      return answered;
    });
    await afterFindingResolved(engine, id, actor);
    return resolved;
  }),
  handle("review.get", ({ id }, { engine }) => reviewView(engine, id)),
  handle("review.select", ({ id, findings }, { engine }) => {
    engine.store.transaction(() => {
      const { task } = load(engine, id);
      const choices = new Map(findings.map((choice) => [choice.id, choice.post]));
      for (const choice of findings) findFinding(engine, task.id, choice.id);
      for (const review of engine.store.reviews.listByTask(task.id)) {
        if (!review.findings.some((finding) => choices.has(finding.id))) continue;
        engine.store.reviews.updateFindings(
          review.id,
          review.findings.map((finding) => ({
            ...finding,
            post: choices.get(finding.id) ?? finding.post,
          })),
        );
      }
    });
    return reviewView(engine, id);
  }),
  handle("feedback.add", async ({ id, items }, { engine, actor }) => {
    const added = engine.store.transaction(() => {
      const { task } = load(engine, id);
      const rows = items.map((item) =>
        engine.store.feedback.insert({
          taskId: task.id,
          source: item.source,
          body: item.body,
          file: item.file ?? null,
          line: item.line ?? null,
        }),
      );
      engine.emit({
        projectId: task.project_id,
        taskId: task.id,
        type: "feedback.added",
        actor,
        data: { feedbackIds: rows.map((row) => row.id) },
      });
      return rows;
    });
    await afterFeedback(engine, id, actor);
    return added;
  }),
  handle("feedback.resolve", ({ id, feedback }, { engine }) => {
    const { task } = load(engine, id);
    const item = engine.store.feedback.get(feedback);
    if (item?.taskId !== task.id) {
      throw new FctryError("not_found", `Feedback ${feedback} of ${task.id} not found`);
    }
    return item.resolvedAt === null ? engine.store.feedback.resolve(item.id) : item;
  }),
  handle("pr.set", async (input, { engine, actor }) => {
    const updated = engine.store.transaction(() => {
      const { task } = load(engine, input.id);
      // A host lookup may finish after a replacement, closure or newer health report.
      if (
        input.ifPr !== undefined &&
        (task.status === "done" ||
          task.status === "cancelled" ||
          !isDeepStrictEqual(task.pr, input.ifPr))
      )
        return null;
      // A fact the caller leaves out keeps the value reported for the same pull request.
      const kept = task.pr?.number === input.number ? task.pr : undefined;
      const pr: TaskPr = { number: input.number, url: input.url, state: input.state };
      const ci = input.ci ?? kept?.ci;
      if (ci !== undefined) pr.ci = ci;
      const comments = input.comments ?? kept?.comments;
      if (comments !== undefined) pr.comments = comments;
      const checks = input.checks ?? kept?.checks;
      if (checks !== undefined) pr.checks = checks;
      const conflicts = input.conflicts ?? kept?.conflicts;
      if (conflicts !== undefined) pr.conflicts = conflicts;
      const behind = input.behind ?? kept?.behind;
      if (behind !== undefined) pr.behind = behind;
      // A positive claim must come with its own complete snapshot. Retained display values
      // can be from a different head, even for the same pull request.
      if (input.state === "open") {
        if (input.mergeable !== undefined) {
          pr.mergeable =
            input.mergeable &&
            input.ci !== undefined &&
            input.checks !== undefined &&
            input.conflicts === false &&
            input.behind !== undefined;
        } else if (
          kept?.state === "open" &&
          kept.url === input.url &&
          kept.mergeable !== undefined &&
          input.ci === undefined &&
          input.checks === undefined &&
          input.conflicts === undefined &&
          input.behind === undefined
        ) {
          pr.mergeable = kept.mergeable;
        }
      }
      const after = engine.store.tasks.update(task.id, { pr });
      engine.emit({
        projectId: task.project_id,
        taskId: task.id,
        type: "pr.updated",
        actor,
        data: {
          number: pr.number,
          state: pr.state,
          ci: pr.ci ?? null,
          comments: pr.comments ?? null,
        },
      });
      return after;
    });
    if (updated === null) return load(engine, input.id).task;
    if (input.state !== "merged") return updated;
    await afterMerged(engine, input.id, actor);
    return load(engine, input.id).task;
  }),
];
