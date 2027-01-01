import { areaSchema, type CommandInput, type TaskDetail as TaskDetailData } from "@fctry/core";
import { createFileRoute, notFound, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import {
  callsOf,
  detailTabs,
  promptOf,
  selectedTab,
  TaskAgentActions,
  TaskDetail,
  type DetailAction,
  type DetailCall,
  type DetailTabData,
} from "../features/detail/index.ts";
import { errorSentence, useLaunch, useLaunchControls } from "../features/launch/index.ts";
import { usePlugins } from "../features/plugin-ui/index.ts";
import { useAction, type Action } from "../lib/action.ts";
import { Loaded } from "../lib/Loaded.tsx";
import { withProject } from "../lib/project.ts";
import { tabRenderersFor } from "../lib/renderers.ts";
import { errorText, rpc, rpcQuery } from "../lib/rpc.ts";
import { pageTitle, useDocumentTitle } from "../lib/title.ts";

interface DetailSearch {
  tab?: string;
  /** The project filter of the board the task was opened from; going back keeps it. */
  project?: string;
}

export const Route = createFileRoute("/$area/$taskId")({
  beforeLoad: ({ params }) => {
    if (!areaSchema.safeParse(params.area).success) notFound({ throw: true });
  },
  validateSearch: (search: Record<string, unknown>): DetailSearch => ({
    ...(typeof search.tab === "string" ? { tab: search.tab } : {}),
    ...(typeof search.project === "string" ? { project: search.project } : {}),
  }),
  // The task title arrives with `task.get` and is set by the component; the id stands in until then.
  head: ({ params }) => ({
    meta: [
      {
        title: pageTitle(
          areaSchema.safeParse(params.area).success ? params.taskId : "Page not found",
        ),
      },
    ],
  }),
  component: DetailRoute,
});

function DetailRoute() {
  const { area, taskId } = Route.useParams();
  const task = useQuery(rpcQuery("task.get", { id: taskId }));
  useDocumentTitle(task.data === undefined ? undefined : `${task.data.id} ${task.data.title}`);
  // Plugins hear that the task was opened (the GitHub connector reads its pull request at once).
  // A signal is best effort: the page works the same when it does not arrive.
  useEffect(() => {
    rpc("signal.send", { name: "task.opened", task: taskId }).catch(() => undefined);
  }, [taskId]);
  const action = useAction([
    ["task.get", { id: taskId }],
    ["spec.get", { id: taskId }],
    ["review.get", { id: taskId }],
    ["board.get"],
    ["dashboard.get"],
  ]);
  return (
    <Loaded query={task}>
      {(data) => <Detail key={data.id} task={data} area={area} action={action} />}
    </Loaded>
  );
}

/** Why a tab's query failed, while it has no data to show. */
function failure(query: UseQueryResult): string | undefined {
  return query.data === undefined && query.isError ? errorText(query.error) : undefined;
}

interface DetailProps {
  task: TaskDetailData;
  area: string;
  action: Action;
}

function Detail({ task, area, action }: DetailProps) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const { tab: requested, project } = Route.useSearch();
  const id = task.id;
  const { plugins } = usePlugins();
  const tabRenderers = tabRenderersFor(task, plugins);
  const tabs = detailTabs(task, tabRenderers).map((tab) => tab.id);
  // The tab that shows why the task needs the human is chosen once, when the page opens: answering
  // the reason clears it, and the page must not switch tabs under the human then.
  const [opened] = useState(() => selectedTab(task, tabs, undefined));
  const tab =
    requested !== undefined && tabs.includes(requested)
      ? requested
      : selectedTab(task, tabs, opened);
  const agent = useLaunch();
  const controls = useLaunchControls();
  const [runId, setRunId] = useState<string | null>(null);
  // Saving the spec and answering a question show their failure where they were made.
  const ownRefresh = [
    ["task.get", { id }],
    ["spec.get", { id }],
    ["decision.list", { id }],
    ["board.get"],
    ["dashboard.get"],
  ] as const;
  const specSave = useAction(ownRefresh);
  const answer = useAction(ownRefresh);
  const proofEdit = useAction([...ownRefresh, ["proof.list", { id }]]);

  const byId = { id };
  const stage = task.process.stages.find((entry) => entry.id === task.stage);
  const triage = stage?.driver === "human" && stage.card === "findings";
  const wantsSpec = tab === "spec";
  // The Proofs tab removes a criterion against the spec it was shown from (`baseHash`).
  const spec = useQuery({ ...rpcQuery("spec.get", byId), enabled: wantsSpec || tab === "proofs" });
  const proofs = useQuery({
    ...rpcQuery("proof.list", byId),
    enabled: wantsSpec || tab === "proofs",
  });
  const decisions = useQuery({ ...rpcQuery("decision.list", byId), enabled: tab === "decisions" });
  const review = useQuery({ ...rpcQuery("review.get", byId), enabled: tab === "review" || triage });
  const gateInput: CommandInput<"gate.get"> = runId === null ? byId : { id, run: runId };
  const gate = useQuery({ ...rpcQuery("gate.get", gateInput), enabled: tab === "gates" });
  const diffFiles = useQuery({ ...rpcQuery("diff.files", byId), enabled: tab === "changes" });

  const data: DetailTabData = {
    ...(spec.data === undefined ? {} : { spec: spec.data }),
    ...(proofs.data === undefined ? {} : { proofs: proofs.data }),
    ...(decisions.data === undefined ? {} : { decisions: decisions.data }),
    ...(review.data === undefined ? {} : { review: review.data }),
    ...(gate.data === undefined ? {} : { gate: gate.data }),
    ...(diffFiles.data === undefined ? {} : { diffFiles: diffFiles.data }),
  };
  const errors = Object.fromEntries(
    Object.entries({
      spec: failure(spec),
      proofs: failure(proofs),
      decisions: failure(decisions),
      review: failure(review),
      gates: failure(gate),
      changes: failure(diffFiles),
    }).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );

  const boardHref = withProject(`/${area}`, project);
  const onBack = useCallback(() => {
    void navigate({ href: boardHref });
  }, [navigate, boardHref]);
  const onOpen = useCallback(
    (href: string) => {
      void navigate({ href });
    },
    [navigate],
  );

  /** Runs a proof removal; a refusal reloads the proofs and the spec it may come from. */
  function removal(work: () => Promise<unknown>): Promise<void> {
    return proofEdit.runAsync(work).catch(async (error: unknown) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["proof.list", { id }] }),
        client.invalidateQueries({ queryKey: ["spec.get", { id }] }),
      ]);
      throw error;
    });
  }

  // First stages and paused or stale tasks have their own start or resume action.
  const offerAgent = task.status === "active" && stage?.driver === "agent" && !task.stale;

  function onAction(detailAction: DetailAction, note: string | null): Promise<void> | undefined {
    if (detailAction === "start" || detailAction === "continue") {
      agent.launch(id, detailAction, { paused: task.status === "paused", stage: task.stage });
      return undefined;
    }
    const work = async () => {
      const posts = detailAction === "post-review" || detailAction === "post-empty";
      const view = posts ? (review.data ?? (await rpc("review.get", byId))) : undefined;
      for (const call of callsOf(detailAction, task, note, view)) {
        await rpc<DetailCall["name"]>(call.name, call.input);
      }
    };
    // A dialog handles the rejection itself; immediate actions use the page's error banner.
    if (promptOf(detailAction, task, { review: review.data }) !== null) {
      return action.runAsync(work);
    }
    action.run(work);
    return undefined;
  }

  return (
    <>
      <TaskDetail
        task={task}
        data={data}
        errors={errors}
        tab={tab}
        onTabChange={(next) => {
          void navigate({ to: ".", search: (prev) => ({ ...prev, tab: next }), replace: true });
        }}
        onAction={onAction}
        onOverride={({ note, handover, ...move }) =>
          action.runAsync(() =>
            rpc("task.override", {
              id,
              ...move,
              ...(note === null ? {} : { note }),
              ...(handover === null ? {} : { handover }),
            }),
          )
        }
        onBack={onBack}
        boardHref={boardHref}
        onOpenTask={onOpen}
        onSaveSpec={(markdown, criteriaChanged, baseHash) =>
          specSave
            .runAsync(() =>
              rpc("spec.set", {
                id,
                markdown,
                ...(criteriaChanged === null ? {} : { criteriaChanged }),
                ...(baseHash === null ? {} : { baseHash }),
              }),
            )
            .catch(async (error: unknown) => {
              // A refused save may come from a newer spec: load it so the editor can offer it.
              await client.invalidateQueries({ queryKey: ["spec.get", { id }] });
              throw error;
            })
        }
        onRemoveProof={(proof, reason) =>
          removal(() =>
            rpc("proof.remove", { id, proof: proof.id, ...(reason === null ? {} : { reason }) }),
          )
        }
        onRemoveCriterion={(criterion, reason, proofIds) =>
          removal(async () => {
            // The criterion shown must still be the one of the spec the removal is checked against.
            const current = spec.data?.spec?.criteria.find((entry) => entry.id === criterion.id);
            if (spec.data?.hash == null || JSON.stringify(current) !== JSON.stringify(criterion)) {
              throw new Error(
                "The proof criteria changed since they were shown. Look at them again, then remove the criterion.",
              );
            }
            await rpc("spec.remove-criterion", {
              id,
              criterion: criterion.id,
              reason,
              proofIds,
              baseHash: spec.data.hash,
            });
          })
        }
        onAnswerDecision={(decisionId, text) =>
          answer.runAsync(() => rpc("decision.answer", { id, decisionId, answer: text }))
        }
        onSelectRun={setRunId}
        onSelectFindings={(findings) => {
          action.run(() => rpc("review.select", { id, findings }));
        }}
        tabRenderers={tabRenderers}
        mergeHint={!plugins.some((plugin) => plugin.id === "github")}
        onCopyPrompt={
          agent.managedFor(task)
            ? (launcher) => {
                agent.copy(id, launcher);
              }
            : undefined
        }
        pluginActions={task.actions.map((item) => (
          <button
            type="button"
            key={`${item.plugin}/${item.id}`}
            onClick={() => {
              controls.requestAction(id, item);
            }}
          >
            {item.title}
          </button>
        ))}
        launch={
          <>
            {(agent.status ?? controls.status) === null ? null : (
              <span className="t-meta" role="status">
                {agent.status ?? controls.status}
              </span>
            )}
            <TaskAgentActions task={task}>{controls.detail(task, offerAgent)}</TaskAgentActions>
          </>
        }
        pending={action.pending || specSave.pending || agent.pending || controls.pending}
        error={errorSentence(agent.error ?? controls.error) ?? action.error}
      />
      {agent.dialog}
      {controls.dialog}
    </>
  );
}
