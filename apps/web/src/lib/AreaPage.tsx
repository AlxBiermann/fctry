import { pluginRefSchema, type Area } from "@fctry/core";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "../components/index.ts";
import { AreaBoard } from "../features/board/index.ts";
import { taskHref, type CardAction } from "../features/cards/index.ts";
import { ActionError } from "../features/settings/AdminLayout.tsx";
import { useAction } from "./action.ts";
import { useLaunch } from "./launch.tsx";
import { Loaded } from "./Loaded.tsx";
import { NewTaskDialog } from "./NewTask.tsx";
import { rpc, rpcQuery } from "./rpc.ts";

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
  const action = useAction([["board.get"], ["dashboard.get"]]);
  const agent = useLaunch();
  const [creating, setCreating] = useState(false);

  function onAction(taskId: string, card: CardAction) {
    switch (card.type) {
      case "start":
        agent.launch(taskId, "start");
        return;
      case "continue":
        agent.launch(taskId, "continue");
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
        if (card.confirm && !window.confirm(`${title} for ${taskId}?`)) return;
        action.run(async () => {
          const result = await rpc("plugin.action", {
            plugin: card.plugin,
            action: card.action,
            task: taskId,
          });
          if (result.message !== null) throw new Error(result.message);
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
            onProcessChange={(ref) => {
              void navigate({ to: ".", search: (prev) => ({ ...prev, process: ref }) });
            }}
            actions={
              <>
                <ActionError message={agent.error ?? action.error} />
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
