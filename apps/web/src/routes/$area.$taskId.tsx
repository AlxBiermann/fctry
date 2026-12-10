import {
  areaSchema,
  type CommandInput,
  type ReviewView,
  type TaskDetail as TaskDetailData,
} from "@fctry/core";
import { createFileRoute, notFound, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { TaskDetail, type DetailAction, type DetailTabData } from "../features/detail/index.ts";
import { useAction, type Action } from "../lib/action.ts";
import { errorSentence, useLaunch, useLaunchControls } from "../features/launch/index.ts";
import { usePlugins } from "../features/plugin-ui/index.ts";
import { Loaded } from "../lib/Loaded.tsx";
import { tabRenderersFor } from "../lib/renderers.ts";
import { rpc, rpcQuery } from "../lib/rpc.ts";
import { pageTitle, useDocumentTitle } from "../lib/title.ts";

interface DetailSearch {
  tab?: string;
}

export const Route = createFileRoute("/$area/$taskId")({
  beforeLoad: ({ params }) => {
    if (!areaSchema.safeParse(params.area).success) notFound({ throw: true });
  },
  validateSearch: (search: Record<string, unknown>): DetailSearch =>
    typeof search.tab === "string" ? { tab: search.tab } : {},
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
  const action = useAction([
    ["task.get", { id: taskId }],
    ["spec.get", { id: taskId }],
    ["review.get", { id: taskId }],
    ["board.get"],
    ["dashboard.get"],
  ]);
  return (
    <Loaded query={task}>{(data) => <Detail task={data} area={area} action={action} />}</Loaded>
  );
}

/** The stage a human-driven stage hands the task to: its first transition to a later stage. */
function forwardStage(task: TaskDetailData): string | undefined {
  const order = task.process.stages.map((stage) => stage.id);
  const at = order.indexOf(task.stage);
  return task.process.transitions.find(
    (transition) => transition.from === task.stage && order.indexOf(transition.to) > at,
  )?.to;
}

/** The findings of the latest review round with the human's post choice, for `review.select`. */
function postChoice(review: ReviewView): { id: string; post: boolean }[] {
  const latest = review.rounds[0];
  return latest === undefined
    ? []
    : latest.findings.map((finding) => ({ id: finding.id, post: finding.post === true }));
}

interface DetailProps {
  task: TaskDetailData;
  area: string;
  action: Action;
}

function Detail({ task, area, action }: DetailProps) {
  const navigate = useNavigate();
  const { tab: requested } = Route.useSearch();
  const id = task.id;
  const { plugins } = usePlugins();
  const tabRenderers = tabRenderersFor(task, plugins);
  const tabs = [...(task.process.detailTabs as readonly string[]), ...Object.keys(tabRenderers)];
  const tab = requested !== undefined && tabs.includes(requested) ? requested : tabs[0];
  const agent = useLaunch();
  const controls = useLaunchControls();
  const [runId, setRunId] = useState<string | null>(null);

  const byId = { id };
  const wantsSpec = tab === "spec";
  const spec = useQuery({ ...rpcQuery("spec.get", byId), enabled: wantsSpec });
  const proofs = useQuery({
    ...rpcQuery("proof.list", byId),
    enabled: wantsSpec || tab === "proofs",
  });
  const decisions = useQuery({ ...rpcQuery("decision.list", byId), enabled: tab === "decisions" });
  const review = useQuery({
    ...rpcQuery("review.get", byId),
    enabled: tab === "review" || task.stage === "triage",
  });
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

  const onBack = useCallback(() => {
    void navigate({ href: `/${area}` });
  }, [navigate, area]);

  function onAction(detailAction: DetailAction, note: string | null) {
    const withNote = note === null ? {} : { note };
    switch (detailAction) {
      case "start":
        agent.launch(id, "start");
        return;
      case "pause":
        action.run(() =>
          rpc("task.pause", {
            id,
            handover: {
              summary: note ?? "",
              done: [],
              next: [],
              openQuestions: [],
              files: [],
            },
          }),
        );
        return;
      case "continue":
        agent.launch(id, "continue");
        return;
      case "approve-spec":
      case "post-review": {
        const to = forwardStage(task);
        action.run(async () => {
          if (detailAction === "post-review") {
            const view = review.data ?? (await rpc("review.get", { id }));
            await rpc("review.select", { id, findings: postChoice(view) });
          }
          await rpc("task.advance", to === undefined ? { id } : { id, to });
        });
        return;
      }
      case "retry":
      case "override":
      case "cancel":
        action.run(() => rpc("task.resolve", { id, action: detailAction, ...withNote }));
        return;
    }
  }

  return (
    <>
      <TaskDetail
        task={task}
        data={data}
        tab={tab}
        onTabChange={(next) => {
          void navigate({ to: ".", search: (prev) => ({ ...prev, tab: next }), replace: true });
        }}
        onAction={onAction}
        onBack={onBack}
        boardHref={`/${area}`}
        onSaveSpec={(markdown, criteriaChanged) => {
          action.run(() =>
            rpc("spec.set", {
              id,
              markdown,
              ...(criteriaChanged === null ? {} : { criteriaChanged }),
            }),
          );
        }}
        onSelectRun={setRunId}
        onSelectFindings={(findings) => {
          action.run(() => rpc("review.select", { id, findings }));
        }}
        tabRenderers={tabRenderers}
        onCopyPrompt={
          agent.herdr
            ? (launcher) => {
                agent.copy(id, launcher);
              }
            : undefined
        }
        launch={
          <>
            {(agent.status ?? controls.status) === null ? null : (
              <span className="t-meta" role="status">
                {agent.status ?? controls.status}
              </span>
            )}
            {controls.detail(task)}
          </>
        }
        pending={action.pending || agent.pending || controls.pending}
        error={errorSentence(agent.error ?? controls.error) ?? action.error}
      />
      {agent.dialog}
      {controls.dialog}
    </>
  );
}
