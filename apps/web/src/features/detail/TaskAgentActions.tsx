import { agentStage, type AgentRun, type TaskDetail } from "@fctry/core";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { buttonClassName, TextButton } from "../../components/index.ts";
import { useAction } from "../../lib/action.ts";
import { rpc, rpcQuery } from "../../lib/rpc.ts";
import { controlsOf, isLive, needsYou, roleLine, type MessageKind } from "../agents/runs.ts";
import { AppLink, runHref } from "../cards/link.tsx";
import { viaHerdr } from "../launch/herdrError.tsx";
import { usePluginRuntimes } from "../plugin-ui/context.tsx";
import { NoteDialog } from "./NoteDialog.tsx";

const LABEL = {
  prompt: "Send prompt",
  steer: "Steer now",
  "follow-up": "Queue follow-up",
};

const CONFIRMED = {
  prompt: "Prompt accepted.",
  steer: "Steering message accepted.",
  "follow-up": "Follow-up queued.",
};

function sameRun(a: AgentRun, b: AgentRun): boolean {
  return (
    a.id === b.id &&
    a.taskId === b.taskId &&
    a.projectId === b.projectId &&
    a.role === b.role &&
    a.runtime === b.runtime
  );
}

function guidance(primary: MessageKind | undefined, alternative: MessageKind | undefined) {
  switch (primary) {
    case "prompt":
      return "Your message starts a new turn.";
    case "steer":
      return alternative === "follow-up"
        ? "Steer the current turn or queue a follow-up for when it finishes."
        : "Your message steers the current turn.";
    case "follow-up":
      return "Your message waits until the current turn finishes.";
    default:
      return "This run can’t take a message right now. You can copy your draft.";
  }
}

/** Adds a short message alongside the existing launch controls, scoped to one live run. */
export function TaskAgentActions({
  task,
  children,
  draft,
}: {
  task: TaskDetail;
  children?: ReactNode;
  draft?: { text: string; warning: string | null; onSent: (confirmation: string) => void };
}) {
  const [target, setTarget] = useState<AgentRun | null>(null);
  const runtimes = usePluginRuntimes(task.project_id);
  const [status, setStatus] = useState<{ runId: string; text: string } | null>(null);
  const { agent, id } = task;
  const runId = agent?.runId;
  const stage = agentStage(task.process, task);
  const role = stage?.role ?? "worker";
  const work =
    runId !== undefined &&
    task.status === "active" &&
    !task.automation_held &&
    !task.stale &&
    stage !== null &&
    !stage.terminal &&
    (agent?.run === undefined || agent.run.role === role);
  const inspect = useQuery({
    ...rpcQuery("agent.inspect", { id, runId: runId ?? "" }),
    enabled: work,
  });
  const action = useAction([
    ["agent.inspect", { id }],
    ["agent.list"],
    ["task.get", { id }],
    ["task.list"],
    ["board.get"],
    ["dashboard.get"],
  ]);
  const current = inspect.data?.run;
  const run =
    work &&
    !inspect.isError &&
    current?.id === runId &&
    current.taskId === id &&
    current.projectId === task.project_id &&
    current.role === role &&
    (agent?.run === undefined || agent.run.runtime === current.runtime)
      ? current
      : null;
  const blocked =
    agent?.run?.approval === true || agent?.state === "blocked" || (run !== null && needsYou(run));
  const kinds =
    run === null || blocked || run.state === "unknown" || agent?.run?.phase !== undefined
      ? []
      : controlsOf(run, { work, resume: false, continue: false }).messages;
  // Keep the draft with the original recipient through a refetch, a role change or a restart.
  const [primary, alternative] = target && run && sameRun(target, run) ? kinds : [];

  async function send(kind: MessageKind | undefined, message: string | null) {
    if (!target || !run || !sameRun(target, run) || !kind || !kinds.includes(kind) || !message) {
      throw new Error("This run can’t take that message now.");
    }
    const call = () => rpc(`agent.${kind}`, { id, runId: target.id, message });
    const receipt = { confirmed: false };
    await action.runAsync(async () => {
      const result = await (target.runtime === "herdr" ? viaHerdr(call) : call());
      receipt.confirmed =
        sameRun(target, result) &&
        isLive(result) &&
        ["idle", "working", "blocked"].includes(result.state);
    });
    if (!receipt.confirmed) {
      throw new Error("Delivery is uncertain. Check this run in Agents before trying again.");
    }
    if (draft) draft.onSent(CONFIRMED[kind]);
    else setStatus({ runId: target.id, text: CONFIRMED[kind] });
  }

  return (
    <>
      {status && status.runId === runId ? (
        <span className="t-meta" role="status">
          {status.text}
        </span>
      ) : null}
      {run && kinds.length > 0 ? (
        <TextButton
          onClick={() => {
            setStatus(null);
            setTarget(run);
          }}
        >
          {draft ? "Review message" : "Message agent"}
        </TextButton>
      ) : null}
      {!draft && blocked && runId && !agent.herdrName ? (
        <AppLink href={runHref(runId, task.project_id)} className={buttonClassName}>
          View request in Agents
        </AppLink>
      ) : (
        children
      )}
      {target === null ? null : (
        <NoteDialog
          title={draft ? "Review message" : "Message agent"}
          sentence={
            <>
              {roleLine(target, runtimes)}
              {" · "}
              {target.taskId}. {guidance(primary, alternative)}{" "}
              <AppLink href={runHref(target.id, target.projectId)}>
                {blocked && target.id === runId ? "View request in Agents" : "View run in Agents"}
              </AppLink>
              {draft?.warning ? <> {draft.warning}</> : null}
            </>
          }
          note={{ label: "Message", required: true, initial: draft?.text }}
          confirmLabel={primary === undefined ? null : LABEL[primary]}
          onConfirm={(text) => send(primary, text)}
          alternative={
            alternative === undefined
              ? undefined
              : {
                  label: LABEL[alternative],
                  onConfirm: (text) => send(alternative, text),
                }
          }
          onClose={() => {
            setTarget(null);
          }}
        />
      )}
    </>
  );
}
