import {
  agentStage,
  backTransition,
  firstAgentStageAtOrBefore,
  forwardTransition,
  parseSpec,
  stageOf,
  type CommandInput,
  type ReviewView,
  type Stage,
  type TaskDetail,
} from "@fctry/core";

/** What a human can do from the detail header. */
export type DetailAction =
  | "start"
  | "write-spec"
  | "pause"
  | "continue"
  | "approve-spec"
  | "send-back"
  | "post-review"
  | "post-empty"
  | "mark-merged"
  | "retry"
  | "override"
  | "note"
  | "cancel"
  | "reopen";

/** A pull request a task names: the one it opened, else the one it reviews or bumps. */
export interface PrRef {
  number: number;
  url: string;
}

/** The header buttons for the task's state: one primary action and the text buttons beside it. */
export interface DetailActions {
  primary: DetailAction | null;
  /** The primary action shows but cannot run yet: the spec is invalid, nothing is chosen. */
  primaryDisabled: boolean;
  others: DetailAction[];
  /** One sentence beside the actions when the stage waits for something done outside fctry. */
  explanation: string | null;
  /** The pull request the header links to (`Open pull request`) for a merge done outside. */
  openPr: PrRef | null;
}

/** What the actions of a page know beyond the task. */
export interface ActionContext {
  review?: ReviewView | undefined;
  editingSpec?: boolean;
}

export function prRefOf(task: TaskDetail): PrRef | null {
  if (task.pr !== null) return { number: task.pr.number, url: task.pr.url };
  const pr: unknown = task.input?.pr;
  if (typeof pr !== "object" || pr === null || !("number" in pr) || !("url" in pr)) return null;
  const { number, url } = pr;
  return typeof number === "number" && typeof url === "string" ? { number, url } : null;
}

/**
 * Why the transition out of the task's stage cannot pass for want of a spec: the problems of the
 * spec when that transition is guarded by `spec.valid` or `spec.frozen`; null when it needs none
 * or the spec is valid.
 */
export function specProblems(task: TaskDetail): string[] | null {
  const forward = forwardTransition(task.process, task.stage);
  if (forward === null) return null;
  if (!forward.guards.includes("spec.valid") && !forward.guards.includes("spec.frozen")) {
    return null;
  }
  if (task.spec_md === null) return ["The task has no spec."];
  const parsed = parseSpec(task.spec_md);
  return parsed.ok ? null : parsed.problems;
}

/** The stage a human sends the task back to from its stage (`spec` to `grilling`); null if none. */
function backStage(task: TaskDetail): Stage | null {
  const back = backTransition(task.process, task.stage);
  return back === null ? null : stageOf(task.process, back.to);
}

/** The stage `Override and advance` moves the task to; null when its stage has no way forward. */
function forwardStage(task: TaskDetail): Stage | null {
  const forward = forwardTransition(task.process, task.stage);
  return forward === null ? null : stageOf(task.process, forward.to);
}

/** A stage title inside a sentence: lower case, unless it is an abbreviation such as `PR`. */
function stageName(stage: Stage | null, fallback: string): string {
  if (stage === null) return fallback;
  return stage.title === stage.title.toUpperCase() ? stage.title : stage.title.toLowerCase();
}

/** The findings of the latest review round with the human's post choice, for `review.select`. */
export function postChoice(review: ReviewView): { id: string; post: boolean }[] {
  const latest = review.rounds[0];
  return latest === undefined
    ? []
    : latest.findings.map((finding) => ({ id: finding.id, post: finding.post === true }));
}

/** How many findings of the latest round are chosen to post, of how many. */
export function postCount(review: ReviewView): { selected: number; total: number } {
  const choice = postChoice(review);
  return { selected: choice.filter((entry) => entry.post).length, total: choice.length };
}

/** The two saved records are separate from messages sent directly to a run. */
export function noteKind(task: TaskDetail): "feedback" | "note" {
  return stageOf(task.process, task.stage)?.driver === "agent" ? "feedback" : "note";
}

/** Mirrors afterFeedback: only an active PR with automation enabled attempts a return. */
function feedbackTarget(task: TaskDetail): Stage | null {
  return task.status === "active" &&
    !task.automation_held &&
    stageOf(task.process, task.stage)?.card === "pr"
    ? backStage(task)
    : null;
}

export function actionLabel(action: DetailAction, task: TaskDetail): string {
  switch (action) {
    case "start":
      return "Start agent";
    case "write-spec":
      return "Write spec";
    case "pause":
      return "Pause task";
    case "continue":
      return agentStage(task.process, task) === null ? "Continue task" : "Resume agent";
    case "approve-spec":
      return "Approve spec";
    case "send-back":
      return `Send back to ${stageName(backStage(task), "the agent")}`;
    case "post-review":
      return "Post review";
    case "post-empty":
      return "Post without findings";
    case "mark-merged":
      return "Mark as merged";
    case "retry":
      return `Send back to ${stageName(firstAgentStageAtOrBefore(task.process, task.stage), "the agent")}`;
    case "override":
      return `Override and advance to ${stageName(forwardStage(task), "the next stage")}`;
    case "note": {
      if (noteKind(task) === "note") return "Add activity note";
      const target = feedbackTarget(task);
      return target === null
        ? "Add task feedback"
        : `Return to ${stageName(target, "the previous stage")} with feedback`;
    }
    case "cancel":
      return "Cancel task";
    case "reopen":
      return "Reopen task";
  }
}

/** What the dialog of an action says, and the note it asks for; actions without one run at once. */
export interface ActionPrompt {
  sentence: string;
  /** The note field; absent for a plain confirmation. */
  note?: { label: string; required: boolean };
}

/** Why a task needs a human, as the retry dialog explains it. */
function retryCause(task: TaskDetail): "review" | "gate" | null {
  if (stageOf(task.process, task.stage)?.role === "reviewer") return "review";
  const reason = task.needs_human_reason ?? "";
  if (reason.startsWith("Review")) return "review";
  if (reason.startsWith("Gate") || task.gate?.green === false) return "gate";
  return null;
}

function prName(task: TaskDetail): string {
  const pr = prRefOf(task);
  return pr === null ? "the pull request" : `pull request #${String(pr.number)}`;
}

export function promptOf(
  action: DetailAction,
  task: TaskDetail,
  context: ActionContext = {},
): ActionPrompt | null {
  const forAgent = { label: "Note for the agent", required: true };
  switch (action) {
    case "pause":
      return {
        sentence: "The task keeps its stage. The next agent reads this summary when it continues.",
        note: { label: "Handover summary", required: true },
      };
    case "retry": {
      const cause = retryCause(task);
      const tail =
        cause === "review"
          ? ", and it gets one more fix round before the review can stop it again."
          : cause === "gate"
            ? ", and the count of red gate runs starts again."
            : ".";
      const target = stageName(
        firstAgentStageAtOrBefore(task.process, task.stage),
        "its agent stage",
      );
      return {
        sentence: `The task goes back to ${target} with your note as feedback${tail}`,
        note: forAgent,
      };
    }
    case "send-back":
      return {
        sentence: `The task goes back to ${stageName(backStage(task), "its agent")} with your note as feedback. The agent reads it before it changes the spec.`,
        note: forAgent,
      };
    case "override":
      return {
        sentence: `The task moves to ${stageName(forwardStage(task), "its next stage")} without checking the guards. The note is kept in its activity.`,
        note: { label: "Why the guards are overridden", required: true },
      };
    case "cancel":
      return {
        sentence:
          "The task stops. Its worktree is removed when it is clean; the branch stays. Reopen task brings it back to its first stage.",
        note: { label: "Note (optional)", required: false },
      };
    case "note": {
      if (noteKind(task) === "note") {
        return {
          sentence: "This saves a note in Activity. No message goes to the agent.",
          note: { label: "Note", required: true },
        };
      }
      const target = feedbackTarget(task);
      return {
        sentence:
          target === null
            ? "The agent can read this feedback when it next checks the task. No live message is sent."
            : `Saving feedback asks fctry to move the task back to ${stageName(target, "the previous stage")}. The feedback stays in fctry and adds no pull request comment.`,
        note: { label: "Feedback", required: true },
      };
    }
    case "post-review": {
      const count = context.review === undefined ? null : postCount(context.review);
      const findings =
        count === null
          ? "the chosen findings"
          : `${String(count.selected)} of ${String(count.total)} ${count.total === 1 ? "finding" : "findings"}`;
      return {
        sentence: `This posts ${findings} to ${prName(task)} under your name.`,
      };
    }
    case "post-empty":
      return {
        sentence: `This posts the review to ${prName(task)} without any finding.`,
      };
    case "mark-merged":
      return {
        sentence: `Say this only once ${prName(task)} is merged. The task finishes.`,
      };
    default:
      return null;
  }
}

const CLOSED = {
  primary: null,
  primaryDisabled: false,
  others: [],
  explanation: null,
  openPr: null,
};

/** The header actions by the task's state, its stage and the guards of the way out of it. */
export function actionsOf(task: TaskDetail, context: ActionContext = {}): DetailActions {
  if (task.status === "cancelled") return { ...CLOSED, primary: "reopen" };
  if (task.status === "done") return CLOSED;
  const base = { ...CLOSED, others: ["cancel"] as DetailAction[] };
  if (task.status === "needs_human") {
    // Each resolution is offered only where it has a stage to go to.
    const retry = firstAgentStageAtOrBefore(task.process, task.stage) !== null;
    const override = forwardTransition(task.process, task.stage) !== null;
    return {
      ...base,
      primary: retry ? "retry" : null,
      others: override ? ["override", "cancel"] : ["cancel"],
    };
  }
  if (task.status === "paused") return { ...base, primary: "continue", others: ["note", "cancel"] };

  const stage = stageOf(task.process, task.stage);
  if (stage === null || stage.terminal === true) return CLOSED;
  const withNote: DetailAction[] = ["note", "cancel"];
  // The link to the live run is primary, even while the agent is starting in Ready.
  if (
    (task.agent?.runId !== undefined && agentStage(task.process, task) !== null) ||
    (task.agent?.run !== undefined && !task.stale && stage.driver === "agent")
  ) {
    return { ...base, others: stage.driver === "agent" ? [...withNote, "pause"] : withNote };
  }
  if (stage.driver !== "human") {
    if (stage.driver === "agent") {
      return { ...base, primary: task.stale ? "continue" : "pause", others: withNote };
    }
    return { ...base, others: withNote };
  }

  const problems = specProblems(task);
  if (task.process.stages[0]?.id === stage.id) {
    return { ...base, primary: problems === null ? "start" : "write-spec", others: withNote };
  }
  if (stage.card === "spec") {
    return {
      ...base,
      primary: "approve-spec",
      primaryDisabled: context.editingSpec === true || problems !== null,
      explanation:
        context.editingSpec === true
          ? "Save or discard your changes in Spec before approving."
          : null,
      others: backStage(task) === null ? withNote : ["send-back", "cancel"],
    };
  }
  if (stage.card === "findings") {
    const count = context.review === undefined ? null : postCount(context.review);
    const none = count?.selected === 0;
    return {
      ...base,
      primary: "post-review",
      primaryDisabled: count === null || none,
      others: none ? ["post-empty", ...withNote] : withNote,
    };
  }
  // A human stage without its own action: the guards of its way out say what the human does.
  const forward = forwardTransition(task.process, task.stage);
  const pr = prRefOf(task);
  if (forward?.guards.includes("pr.merged") === true && pr !== null) {
    return {
      ...base,
      primary: "mark-merged",
      others: withNote,
      explanation: `Merge pull request #${String(pr.number)}, then mark it as merged here.`,
      openPr: pr,
    };
  }
  // The verdict bar already says what such a stage waits for.
  return { ...base, others: withNote };
}

/** The commands this page sends, by name. */
type DetailCommand =
  | "task.pause"
  | "task.advance"
  | "task.resolve"
  | "task.cancel"
  | "task.reopen"
  | "task.note"
  | "feedback.add"
  | "review.select"
  | "pr.set";

/** One command call of an action. */
export type DetailCall = {
  [N in DetailCommand]: { name: N; input: CommandInput<N> };
}[DetailCommand];

/** Thrown for an action that runs no command: it launches an agent or opens the editor. */
function noCommand(action: DetailAction): never {
  throw new Error(`${action} runs no command`);
}

/**
 * The commands an action sends, in order. `note` is what the human wrote in its dialog; `review`
 * is the task's review for the post actions. `start`, `continue` and `write-spec` run none.
 */
export function callsOf(
  action: DetailAction,
  task: TaskDetail,
  note: string | null,
  review?: ReviewView,
): DetailCall[] {
  const id = task.id;
  const withNote = note === null ? {} : { note };
  const forward = forwardTransition(task.process, task.stage);
  const advance: DetailCall = {
    name: "task.advance",
    input: forward === null ? { id } : { id, to: forward.to },
  };
  const feedback = (body: string): DetailCall => ({
    name: "feedback.add",
    input: { id, items: [{ source: "human", body }] },
  });
  switch (action) {
    case "start":
    case "continue":
    case "write-spec":
      return noCommand(action);
    case "pause":
      return [
        {
          name: "task.pause",
          input: {
            id,
            handover: { summary: note ?? "", done: [], next: [], openQuestions: [], files: [] },
          },
        },
      ];
    case "approve-spec":
      return [advance];
    case "send-back": {
      const back = backTransition(task.process, task.stage);
      const to: DetailCall = {
        name: "task.advance",
        input: back === null ? { id } : { id, to: back.to },
      };
      return note === null ? [to] : [feedback(note), to];
    }
    case "post-review":
    case "post-empty": {
      const choice = review === undefined ? [] : postChoice(review);
      const findings =
        action === "post-empty" ? choice.map((entry) => ({ ...entry, post: false })) : choice;
      return [{ name: "review.select", input: { id, findings } }, advance];
    }
    case "mark-merged": {
      const pr = prRefOf(task);
      if (pr === null) throw new Error(`${id} names no pull request.`);
      return [{ name: "pr.set", input: { id, number: pr.number, url: pr.url, state: "merged" } }];
    }
    case "retry":
    case "override":
      return [{ name: "task.resolve", input: { id, action, ...withNote } }];
    case "cancel":
      return task.status === "needs_human"
        ? [{ name: "task.resolve", input: { id, action: "cancel", ...withNote } }]
        : [{ name: "task.cancel", input: { id, ...withNote } }];
    case "note":
      if (note === null) return [];
      return noteKind(task) === "feedback"
        ? [feedback(note)]
        : [{ name: "task.note", input: { id, text: note } }];
    case "reopen":
      return [{ name: "task.reopen", input: { id } }];
  }
}
