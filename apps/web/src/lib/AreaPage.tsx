import { pluginRefSchema, type Area } from "@fctry/core";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "../components/index.ts";
import { AreaBoard } from "../features/board/index.ts";
import { taskHref, type CardAction } from "../features/cards/index.ts";
import { LaunchError, useLaunch, useLaunchControls } from "../features/launch/index.ts";
import { usePlugins } from "../features/plugin-ui/index.ts";
import { Loaded } from "./Loaded.tsx";
import { NewTaskDialog } from "./NewTask.tsx";
import { cardRenderersWith } from "./renderers.ts";
import { rpcQuery } from "./rpc.ts";

/** Search params of an area board besides the root's `project`. */
export interface AreaSearch {
  /** The selected process of an area with several (`core/improve` under Maintain). */
  process?: string;
}

export function validateAreaSearch(search: Record<string, unknown>): AreaSearch {
  const process = pluginRefSchema.safeParse(search.process);
  return process.success ? { process: process.data } : {};
}

export interface AreaPageProps {
  area: Area;
  project: string | undefined;
  process: string | undefined;
}

/**
 * An area board read from `board.get`: `New task` as its primary action, `Start` and
 * `Continue task` launching an agent, plugin actions run after confirmation.
 */
export function AreaPage({ area, project, process }: AreaPageProps) {
  const navigate = useNavigate();
  const board = useQuery(
    rpcQuery("board.get", {
      area,
      ...(project === undefined ? {} : { project }),
      ...(process === undefined ? {} : { process }),
    }),
  );
  const projects = useQuery(rpcQuery("project.list", {}));
  const agent = useLaunch();
  const controls = useLaunchControls();
  const { plugins } = usePlugins();
  const [creating, setCreating] = useState(false);

  function onAction(taskId: string, card: CardAction) {
    switch (card.type) {
      case "start":
        agent.launch(taskId, "start");
        return;
      case "continue":
        agent.launch(taskId, "continue");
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
        const title =
          entry?.actions.find((item) => item.plugin === card.plugin && item.id === card.action)
            ?.title ?? card.action;
        controls.requestAction(taskId, {
          plugin: card.plugin,
          id: card.action,
          title,
          confirm: card.confirm,
        });
        return;
      }
    }
  }

  return (
    <Loaded query={board}>
      {(data) => (
        <>
          <AreaBoard
            board={data}
            onAction={onAction}
            copyPrompt={agent.herdr}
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
            actions={
              <>
                <LaunchError message={agent.error ?? controls.error} />
                {(agent.status ?? controls.status) === null ? null : (
                  <span className="t-meta" role="status">
                    {agent.status ?? controls.status}
                  </span>
                )}
                <Button
                  onClick={() => {
                    setCreating(true);
                  }}
                >
                  New task
                </Button>
              </>
            }
          />
          {agent.dialog}
          {controls.dialog}
          {creating ? (
            <NewTaskDialog
              area={area}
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
