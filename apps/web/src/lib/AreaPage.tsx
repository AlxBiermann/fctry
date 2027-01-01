import { pluginRefSchema, type Area } from "@fctry/core";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { ActionMenu, Button, buttonClassName } from "../components/index.ts";
import { AreaBoard, maintainSearchOf, type MaintainSearch } from "../features/board/index.ts";
import { AppLink, taskHref, type CardAction } from "../features/cards/index.ts";
import { LaunchError, useLaunch, useLaunchControls } from "../features/launch/index.ts";
import { usePlugins } from "../features/plugin-ui/index.ts";
import { Loaded } from "./Loaded.tsx";
import { NewTaskDialog } from "./NewTask.tsx";
import { cardRenderersWith } from "./renderers.ts";
import { rpc, rpcQuery } from "./rpc.ts";

/** At most this many cancelled tasks are listed under a board, the most recent ones. */
const CANCELLED_LIMIT = 50;

/**
 * Search params of an area board besides the root's `project`; the Maintain board adds
 * `mergeable=1` (`Mergeable only`) and `group=dependency` (`Group by` dependency).
 */
export interface AreaSearch extends MaintainSearch {
  /** The selected process of an area with several (`core/improve` under Maintain). */
  process?: string;
  /** The board's filter text. */
  q?: string;
  /** Open the board's creation dialog. */
  new?: 1;
}

export function validateAreaSearch(search: Record<string, unknown>): AreaSearch {
  const process = pluginRefSchema.safeParse(search.process);
  const q = typeof search.q === "string" && search.q.trim() !== "" ? search.q : undefined;
  return {
    ...(process.success ? { process: process.data } : {}),
    ...(q === undefined ? {} : { q }),
    ...(search.new === 1 || search.new === "1" ? { new: 1 } : {}),
    ...maintainSearchOf(search),
  };
}

/** The search params with `filter` as `q`, or without `q` when the filter is empty. */
function withFilter<S extends { q?: string }>(search: S, filter: string): S {
  const next = { ...search };
  if (filter.trim() === "") delete next.q;
  else next.q = filter;
  return next;
}

export interface AreaPageProps {
  area: Area;
  project: string | undefined;
  process: string | undefined;
}

/**
 * An area board read from `board.get`: `New task` as its primary action, `Start` and
 * `Continue task` launching an agent, plugin actions run after confirmation. The filter lives in
 * the `q` search param, `Mergeable only` and `Group by` of Maintain in `mergeable` and `group`,
 * so they survive a reload and can be linked; the cancelled tasks of the shown process are listed
 * below the board.
 */
export function AreaPage({ area, project, process }: AreaPageProps) {
  const navigate = useNavigate();
  const { q, new: creating, mergeable, group } = useSearch({ strict: false });
  const board = useQuery(
    rpcQuery("board.get", {
      area,
      ...(project === undefined ? {} : { project }),
      ...(process === undefined ? {} : { process }),
    }),
  );
  const shownProcess = process ?? board.data?.process;
  const cancelled = useQuery({
    ...rpcQuery("task.list", {
      ...(project === undefined ? {} : { project }),
      ...(shownProcess === undefined ? {} : { process: shownProcess }),
      status: "cancelled",
      limit: CANCELLED_LIMIT,
    }),
    enabled: shownProcess !== undefined,
  });
  const projects = useQuery(rpcQuery("project.list", {}));
  const agent = useLaunch();
  const controls = useLaunchControls();
  const { plugins } = usePlugins();

  function setCreating(open: boolean) {
    void navigate({
      to: ".",
      replace: true,
      search: (prev) => {
        const next = { ...prev };
        if (open) next.new = 1;
        else delete next.new;
        return next;
      },
    });
  }

  // Plugins hear that the board was opened (the GitHub connector syncs when it has not lately).
  // A signal is best effort: the board works the same when it does not arrive.
  useEffect(() => {
    if (shownProcess === undefined) return;
    rpc("signal.send", {
      name: "board.opened",
      area,
      process: shownProcess,
      ...(project === undefined ? {} : { project }),
    }).catch(() => undefined);
  }, [area, project, shownProcess]);

  function onAction(taskId: string, card: CardAction) {
    switch (card.type) {
      case "start":
        agent.launch(taskId, "start", { paused: false, stage: card.stage });
        return;
      case "continue":
        agent.launch(taskId, "continue", { paused: card.paused, stage: card.stage });
        return;
      case "copy-prompt":
        agent.copy(taskId, card.launcher);
        return;
      case "review-spec":
        void navigate({ href: `${taskHref(area, taskId)}?tab=spec` });
        return;
      case "plugin": {
        const entry = board.data?.columns
          .flatMap((column) => column.cards)
          .find((candidate) => candidate.id === taskId);
        const action = entry?.actions.find(
          (item) => item.plugin === card.plugin && item.id === card.action,
        );
        if (action !== undefined) controls.requestAction(taskId, action);
        return;
      }
    }
  }

  return (
    <Loaded query={board}>
      {(data) => (
        <>
          <AreaBoard
            key={`${data.process}:${data.projectId ?? ""}`}
            board={data}
            onAction={onAction}
            copyPrompt={agent.managed}
            renderers={cardRenderersWith(plugins)}
            launch={(card) =>
              controls.card(
                card,
                data.columns.find((column) => column.stage.id === card.stage)?.stage.driver ?? null,
              )
            }
            onProcessChange={(ref) => {
              void navigate({ to: ".", search: (prev) => ({ ...prev, process: ref }) });
            }}
            {...(q === undefined ? {} : { filter: q })}
            onFilterChange={(value) => {
              void navigate({
                to: ".",
                replace: true,
                search: (prev) => withFilter(prev, value),
              });
            }}
            mergeableOnly={mergeable === 1}
            onMergeableOnlyChange={(on) => {
              void navigate({
                to: ".",
                replace: true,
                search: (prev) => {
                  const next = { ...prev };
                  if (on) next.mergeable = 1;
                  else delete next.mergeable;
                  return next;
                },
              });
            }}
            grouping={group ?? "stage"}
            onGroupingChange={(grouping) => {
              void navigate({
                to: ".",
                replace: true,
                search: (prev) => {
                  const next = { ...prev };
                  if (grouping === "dependency") next.group = grouping;
                  else delete next.group;
                  return next;
                },
              });
            }}
            {...(cancelled.data === undefined
              ? {}
              : { cancelled: { tasks: cancelled.data, limit: CANCELLED_LIMIT } })}
            actions={
              <>
                <LaunchError message={agent.error ?? controls.error} />
                {(agent.status ?? controls.status) === null ? null : (
                  <span className="t-meta" role="status">
                    {agent.status ?? controls.status}
                  </span>
                )}
                {projects.data?.length === 0 ? (
                  <AppLink href="/projects" className={buttonClassName}>
                    Add a project
                  </AppLink>
                ) : (
                  <Button
                    onClick={() => {
                      setCreating(true);
                    }}
                  >
                    New task
                  </Button>
                )}
                {data.actions.length > 0 ? (
                  <ActionMenu label="More board actions" disabled={controls.pending}>
                    {data.actions.map((action) => (
                      <button
                        type="button"
                        key={`${action.plugin}/${action.id}`}
                        onClick={() => {
                          controls.requestBoardAction(data.projectId, action);
                        }}
                      >
                        {action.title}
                      </button>
                    ))}
                  </ActionMenu>
                ) : null}
              </>
            }
          />
          {agent.dialog}
          {controls.dialog}
          {creating && projects.data?.length !== 0 ? (
            <NewTaskDialog
              board={data}
              projects={projects.data ?? []}
              project={project}
              onClose={() => {
                setCreating(false);
              }}
            />
          ) : null}
        </>
      )}
    </Loaded>
  );
}
