import {
  parseSpec,
  type AgentsView,
  type Area,
  type Board,
  type ProjectSummary,
  type SettingsView,
} from "@fctry/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import {
  Button,
  Field,
  Input,
  Segments,
  Select,
  StageLine,
  Textarea,
} from "../components/index.ts";
import { taskHref } from "../features/cards/index.ts";
import { launchRuntime } from "../features/launch/runtime.ts";
import { ActionError, Checkbox } from "../features/settings/AdminLayout.tsx";
import { useAction } from "./action.ts";
import { Modal } from "./Modal.tsx";
import { withProject } from "./project.ts";
import { rpc, rpcQuery } from "./rpc.ts";
import { SpecInput, specHint, specText, type SpecDraft } from "./SpecInput.tsx";
import styles from "./NewTask.module.css";

interface Choice {
  ref: string;
  title: string;
  area: Area;
  hint?: string;
}

const STARTS: Choice[] = [
  {
    ref: "core/refine",
    title: "Plan an idea",
    area: "refine",
    hint: "In Refine, an agent clarifies the goal and drafts a spec. Your approval creates a Build task.",
  },
  {
    ref: "core/fix",
    title: "Fix a bug",
    area: "build",
    hint: "On the Build board, an agent reproduces the bug, writes a spec and checks the fix.",
  },
  {
    ref: "core/build",
    title: "Build from a spec",
    area: "build",
  },
];

export interface NewTaskDialogProps {
  /** Home offers the three starting points. Boards also keep their own processes. */
  board?: Pick<Board, "area" | "process" | "processes">;
  projects: readonly Pick<ProjectSummary, "id" | "name">[];
  /** The project selected in the sidebar; undefined is `All projects`. */
  project: string | undefined;
  onClose: () => void;
}

function choicesFor(board: NewTaskDialogProps["board"]): Choice[] {
  if (!board) return STARTS;
  const local = board.processes.map((option) => ({ ...option, area: board.area }));
  if (board.area !== "build" && board.area !== "refine") return local;
  return [...STARTS, ...local.filter(({ ref }) => !STARTS.some((start) => start.ref === ref))];
}

/** In the three built-in flows the first transition goes to the second stage, including inserts. */
function nextStep(
  process: string,
  specReady: boolean,
  agents: AgentsView | undefined,
  config: SettingsView["config"] | undefined,
  manualStart: boolean,
): string | null {
  if (process === "core/build" && !specReady) {
    return "You can save this task. It will wait in Ready until you finish the spec on the Spec tab.";
  }
  if (!STARTS.some((start) => start.ref === process)) return null;
  const stage = agents?.processes.find((option) => option.ref === process)?.stages[1];
  if (stage && stage.driver !== "agent") return `The next step for this project is ${stage.title}.`;
  if (!agents || !config || !stage?.role) {
    return process === "core/build" && !manualStart
      ? "If automatic launch is enabled, creating this task may start an agent."
      : null;
  }
  const runtime = launchRuntime(
    { herdr: config.herdr, agents: agents.defaults, runtimes: agents.runtimes },
    agents.overrides ?? undefined,
    process,
    stage.role,
  );
  if (!runtime) return "Choose Start agent on the task to copy a prompt into your own agent.";
  if (process === "core/build" && config.scheduler.autoLaunch && !manualStart) {
    return "Automatic launch is on. Creating this task may start an agent immediately.";
  }
  return "Choose Start agent on the task when you’re ready.";
}

export function NewTaskDialog({ board, projects, project, onClose }: NewTaskDialogProps) {
  const navigate = useNavigate();
  const action = useAction([["board.get"], ["dashboard.get"], ["project.list"], ["task.list"]]);
  const projectField = useRef<HTMLSelectElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<string>();
  const projectId =
    project ?? picked ?? (projects.length === 1 ? projects[0]?.id : undefined) ?? "";
  const [process, setProcess] = useState(board?.process ?? "core/refine");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  // A spec can contain commands. It belongs only to the process where it was entered.
  const [specs, setSpecs] = useState<Record<string, SpecDraft>>({});
  const [batch, setBatch] = useState(false);
  const [waitForStart, setWaitForStart] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const choices = choicesFor(board);
  const selected = choices.find((entry) => entry.ref === process);
  const withSpec = selected?.area === "build" && process !== "core/fix";
  const draft = withSpec ? (specs[process] ?? "") : "";
  const spec = specText(draft);
  const parsed = spec.trim() ? parseSpec(spec) : null;
  const otherDrafts = choices.filter(
    (entry) => entry.ref !== process && specText(specs[entry.ref] ?? "").trim(),
  );
  const name = title.trim();
  const owner = projects.find((entry) => entry.id === projectId);
  const fixedProject = project !== undefined || (projects.length === 1 && !!owner);
  const agents = useQuery({
    ...rpcQuery("settings.agents", { project: projectId }),
    enabled: projectId !== "",
  });
  const settings = useQuery(rpcQuery("settings.get", {}));
  const stages = agents.data?.processes.find((entry) => entry.ref === process)?.stages;
  // A project plugin can replace the interview skill and its input contract.
  const interview =
    process === "core/refine" &&
    (stages === undefined || stages.some((stage) => stage.skill === "core/refine"));
  const manualStart = process === "core/build" && waitForStart;
  const canWait =
    process === "core/build" &&
    (waitForStart || settings.data?.config.scheduler.autoLaunch !== false);
  const next = nextStep(
    process,
    parsed?.ok === true,
    agents.data,
    settings.data?.config,
    manualStart,
  );

  function submit() {
    setSubmitted(true);
    if (!selected || action.pending) return;
    if (!project && !owner) {
      projectField.current?.focus();
      return;
    }
    if (!name) {
      titleField.current?.focus();
      return;
    }
    action.run(async () => {
      const created = await rpc("task.create", {
        project: projectId,
        process,
        title: name,
        ticket: { source: "manual", title: name, body: body.trim() },
        ...(spec.trim() ? { spec } : {}),
        ...(interview && batch ? { input: { interview: "batch" } } : {}),
        ...(manualStart ? { input: { manualStart: true } } : {}),
      });
      const tab = process === "core/build" && !parsed?.ok ? "?tab=spec" : "";
      onClose();
      await navigate({ href: withProject(taskHref(selected.area, created.id) + tab, projectId) });
    });
  }

  return (
    <Modal
      title="New task"
      sentence={
        fixedProject
          ? `For ${owner?.name ?? projectId}. Only a title is required.`
          : "Only a project and a title are required."
      }
      wide
      busy={action.pending}
      onSubmit={submit}
      onClose={onClose}
      buttons={
        <>
          {canWait ? (
            <Checkbox
              label="Skip automatic start for this task"
              checked={manualStart}
              disabled={action.pending}
              onChange={(event) => {
                setWaitForStart(event.currentTarget.checked);
              }}
            />
          ) : null}
          <Button type="submit" disabled={action.pending || !selected}>
            Create task
          </Button>
        </>
      }
    >
      {choices.length > 1 ? (
        <div className={choices.length === 3 ? styles.choices : undefined}>
          <Segments
            label="Process"
            options={choices.map((entry) => ({ id: entry.ref, label: entry.title }))}
            value={process}
            onChange={setProcess}
          />
        </div>
      ) : null}
      <div className={styles.fields}>
        {!fixedProject ? (
          <Field label="Project" {...(submitted && !owner ? { error: "Choose a project." } : {})}>
            {(control) => (
              <Select
                {...control}
                ref={projectField}
                required
                value={projectId}
                onChange={(event) => {
                  setPicked(event.currentTarget.value);
                }}
              >
                <option value="">Choose a project</option>
                {projects.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <Field label="Title" {...(submitted && !name ? { error: "Give the task a title." } : {})}>
          {(control) => (
            <Input
              {...control}
              ref={titleField}
              required
              autoFocus
              value={title}
              onChange={(event) => {
                setTitle(event.currentTarget.value);
              }}
            />
          )}
        </Field>
      </div>
      <div className={styles.ticket}>
        <Field
          label="Ticket"
          hint={
            process === "core/fix"
              ? "Optional. Include what happened and how to reproduce it."
              : "Optional. Add context and instructions for the agent in Markdown."
          }
        >
          {(control) => (
            <Textarea
              {...control}
              className={styles.body}
              rows={3}
              value={body}
              onChange={(event) => {
                setBody(event.currentTarget.value);
              }}
            />
          )}
        </Field>
      </div>
      {interview ? (
        <Checkbox
          label="Ask independent questions together"
          hint="By default, the agent asks one question at a time."
          checked={batch}
          onChange={(event) => {
            setBatch(event.currentTarget.checked);
          }}
        />
      ) : null}
      {withSpec ? (
        <SpecInput
          draft={draft}
          disabled={action.pending}
          onChange={(value) => {
            setSpecs((current) => ({ ...current, [process]: value }));
          }}
        />
      ) : null}
      <div className={styles.preview} role="group" aria-label="Task preview">
        {stages?.[0] ? <StageLine stages={stages} current={stages[0].id} /> : null}
        <div role="status">
          {selected?.hint ? <p>{selected.hint}</p> : null}
          {parsed ? (
            <p>
              {parsed.ok
                ? "The spec format is valid."
                : `Incomplete spec. ${specHint(draft, parsed.problems[0] ?? "")}`}
            </p>
          ) : null}
          {next ? <p>{next}</p> : null}
          {otherDrafts.map((draft) => (
            <p key={draft.ref}>
              Switch back to “{draft.title}” to edit your spec. Creating this task will discard that
              draft.
            </p>
          ))}
        </div>
      </div>
      <ActionError message={action.error} />
    </Modal>
  );
}
