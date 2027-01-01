import type { AgentRun, TaskSummary } from "@fctry/core";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { AgentsPage } from "../features/agents/AgentsPage.tsx";
import { isLive, selectRun, shouldRefresh, type RunCommand } from "../features/agents/runs.ts";
import { useLaunch, viaHerdr } from "../features/launch/index.ts";
import { useAction } from "../lib/action.ts";
import { Loaded } from "../lib/Loaded.tsx";
import { withProject } from "../lib/project.ts";
import { errorText, rpc, rpcQuery } from "../lib/rpc.ts";
import { titleHead } from "../lib/title.ts";

interface AgentsSearch {
  /**
   * The open run; without it the page opens the run that needs you most. A run the page does not
   * list is shown as unavailable, never replaced by another.
   */
  run?: string;
}

/** How often the open run's log is read again while its agent writes to it. */
const STREAM_MS = 1500;

export const Route = createFileRoute("/agents")({
  validateSearch: (search: Record<string, unknown>): AgentsSearch =>
    typeof search.run === "string" && search.run !== "" ? { run: search.run } : {},
  head: titleHead("Agents"),
  component: AgentsRoute,
});

/**
 * Runs one control of the console against the run it was shown for (`runId`), never another.
 * `Resume agent` and `Continue task` of a paused task name the stage it was seen paused in, so the
 * daemon refuses them once the task changed. Resolves with the run the daemon answered, or null
 * for `Show terminal`, for `Continue task` of a task paused in a stage no agent works (no agent
 * starts) and for a resume that started none.
 */
function send(run: AgentRun, command: RunCommand): Promise<AgentRun | null> {
  const target = { id: run.taskId, runId: run.id };
  const call = async (): Promise<AgentRun | null> => {
    switch (command.kind) {
      case "prompt":
        return rpc("agent.prompt", { ...target, message: command.message });
      case "steer":
        return rpc("agent.steer", { ...target, message: command.message });
      case "follow-up":
        return rpc("agent.follow-up", { ...target, message: command.message });
      case "answer":
        return rpc("agent.answer", {
          ...target,
          requestId: command.requestId,
          answers: command.answers,
        });
      case "respond":
        return rpc("agent.respond", {
          ...target,
          requestId: command.requestId,
          optionId: command.optionId,
        });
      case "interrupt":
        return rpc("agent.interrupt", target);
      case "pause":
        return rpc("agent.pause", target);
      case "stop":
        return rpc("agent.stop", target);
      case "detach":
        return rpc("agent.detach", target);
      case "resume":
        return rpc("agent.resume", {
          ...target,
          ...(command.pausedStage === undefined ? {} : { pausedStage: command.pausedStage }),
          steering: command.steering,
        });
      case "continue":
        return rpc("agent.resume", { id: run.taskId, pausedStage: command.pausedStage });
      case "focus":
        await rpc("herdr.focus", target);
        return null;
    }
  };
  return run.runtime === "herdr" ? viaHerdr(call) : call();
}

function AgentsRoute() {
  const navigate = useNavigate();
  const { project, run: wanted } = Route.useSearch();
  const scoped = project === undefined ? {} : { project };
  const runs = useQuery(rpcQuery("agent.list", scoped));
  const active = useQuery(rpcQuery("task.list", { ...scoped, status: "active" }));
  const paused = useQuery(rpcQuery("task.list", { ...scoped, status: "paused" }));
  const projects = useQuery(rpcQuery("project.list", {}));
  const current = runs.data === undefined ? null : selectRun(runs.data, wanted);
  const missing = runs.data !== undefined && current === null ? (wanted ?? null) : null;
  const launch = useLaunch();
  const inspect = useQuery({
    ...rpcQuery("agent.inspect", { id: current?.taskId ?? "", runId: current?.id ?? "" }),
    enabled: current !== null,
    // T3 may ask its next question while the run still shows as blocked.
    refetchInterval: (query) => {
      const run = query.state.data?.run ?? current;
      return run !== null && shouldRefresh(run) ? STREAM_MS : false;
    },
  });
  const action = useAction([
    ["agent.list"],
    ["agent.inspect"],
    ["task.list"],
    ["task.get"],
    ["board.get"],
    ["dashboard.get"],
  ]);

  // An answer that arrives after the human switched project or opened another run must not take
  // them away from it. The address counts, not the resolved run: the refetch after an action may
  // resolve another default.
  const view = { project, run: wanted };
  const viewNow = useRef(view);
  useEffect(() => {
    viewNow.current = view;
  });

  function open(runId: string) {
    void navigate({ to: ".", search: (prev) => ({ ...prev, run: runId }), replace: true });
  }

  /** Opens the run a start or resume returned, unless the human moved on meanwhile. */
  function follow(asked: typeof view, run: AgentRun | undefined) {
    const now = viewNow.current;
    if (run !== undefined && now.project === asked.project && now.run === asked.run) open(run.id);
  }

  // The inspected run is fresher than the list; an answer for another run is never shown.
  const detail = current !== null && inspect.data?.run.id === current.id ? inspect.data : undefined;
  const selected = current !== null && !isLive(current) ? current : (detail?.run ?? current);
  const tasks: TaskSummary[] | undefined =
    active.data === undefined || paused.data === undefined
      ? undefined
      : [...active.data, ...paused.data];
  const tasksError = active.isError
    ? errorText(active.error)
    : paused.isError
      ? errorText(paused.error)
      : null;
  const scope =
    project === undefined
      ? "any project"
      : (projects.data?.find((entry) => entry.id === project)?.name ?? project);

  return (
    <>
      <Loaded query={runs}>
        {(list) => (
          <AgentsPage
            runs={list}
            selected={selected}
            missing={missing}
            logs={detail?.logs}
            logsError={
              inspect.isError && (detail === undefined || selected?.runtime === "t3")
                ? errorText(inspect.error)
                : null
            }
            tasks={tasks}
            tasksError={tasksError}
            scope={scope}
            settingsHref={withProject("/settings/agents", project ?? null)}
            newTaskHref={withProject("/?new=1", project ?? null)}
            onSelect={open}
            onCommand={async (run, command) => {
              const asked = view;
              const answer: { run?: AgentRun } = {};
              await action.runAsync(async () => {
                const next = await send(run, command);
                // Resuming an ended run starts a new one: the page opens it.
                if (command.kind === "resume" && next !== null) answer.run = next;
              });
              follow(asked, answer.run);
            }}
            onStart={async (task, steering) => {
              const asked = view;
              // The task's stage decides, as the dialog showed it: a runtime starts or resumes
              // its role's agent, a role without one opens the copy field, and a task paused in a
              // stage no agent works continues without one. A task changed since is left alone.
              const run = await launch.start(
                task.id,
                { paused: task.status === "paused", stage: task.stage },
                steering,
              );
              follow(asked, run ?? undefined);
            }}
          />
        )}
      </Loaded>
      {launch.dialog}
    </>
  );
}
