import type { Area, Board, ProjectSummary } from "@fctry/core";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Button, Field, Input, Select, Textarea } from "../components/index.ts";
import { taskHref } from "../features/cards/index.ts";
import { ActionError } from "../features/settings/AdminLayout.tsx";
import { useAction } from "./action.ts";
import { Modal } from "./Modal.tsx";
import { rpc } from "./rpc.ts";

/** Processes whose first transition is guarded by `spec.frozen`: a task cannot start without a spec. */
const SPEC_TO_START: Readonly<Partial<Record<string, true>>> = { "core/build": true };

export interface NewTaskDialogProps {
  area: Area;
  board: Board;
  projects: readonly ProjectSummary[];
  /** The project selected in the sidebar; undefined is `All projects`. */
  project: string | undefined;
  onClose: () => void;
}

/** `New task`: creates a task in the area's process with a manual ticket, then opens it. */
export function NewTaskDialog({ area, board, projects, project, onClose }: NewTaskDialogProps) {
  const navigate = useNavigate();
  const action = useAction([["board.get"], ["dashboard.get"], ["project.list"]]);
  const [projectId, setProjectId] = useState(project ?? "");
  const [process, setProcess] = useState(board.process);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [spec, setSpec] = useState("");
  const [problems, setProblems] = useState<{ project?: string; title?: string }>({});
  const withSpec = area === "build";
  const specToStart = SPEC_TO_START[process] === true;

  function submit() {
    const name = title.trim();
    const found = {
      ...(projectId === "" ? { project: "Choose the project the task belongs to." } : {}),
      ...(name === ""
        ? { title: "Title is required. Write one, then create the task again." }
        : {}),
    };
    setProblems(found);
    if (found.project !== undefined || found.title !== undefined) return;
    action.run(async () => {
      const created = await rpc("task.create", {
        project: projectId,
        process,
        title: name,
        ticket: { source: "manual", title: name, body: body.trim() },
        ...(withSpec && spec.trim() !== "" ? { spec } : {}),
      });
      onClose();
      await navigate({ href: taskHref(area, created.id) });
    });
  }

  return (
    <Modal
      title="New task"
      sentence="The task starts in the first stage of its process with this text as its ticket."
      wide
      onSubmit={submit}
      onClose={onClose}
      buttons={
        <Button type="submit" disabled={action.pending}>
          Create task
        </Button>
      }
    >
      {project === undefined ? (
        <Field
          label="Project"
          {...(problems.project === undefined ? {} : { error: problems.project })}
        >
          {(control) => (
            <Select
              {...control}
              value={projectId}
              onChange={(event) => {
                setProjectId(event.currentTarget.value);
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
      {board.processes.length > 1 ? (
        <Field label="Process">
          {(control) => (
            <Select
              {...control}
              value={process}
              onChange={(event) => {
                setProcess(event.currentTarget.value);
              }}
            >
              {board.processes.map((entry) => (
                <option key={entry.ref} value={entry.ref}>
                  {entry.title}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
      <Field label="Title" {...(problems.title === undefined ? {} : { error: problems.title })}>
        {(control) => (
          <Input
            {...control}
            autoFocus
            value={title}
            onChange={(event) => {
              setTitle(event.currentTarget.value);
            }}
          />
        )}
      </Field>
      <Field label="Ticket" hint="Optional. What the task is about, in Markdown.">
        {(control) => (
          <Textarea
            {...control}
            rows={4}
            value={body}
            onChange={(event) => {
              setBody(event.currentTarget.value);
            }}
          />
        )}
      </Field>
      {withSpec ? (
        <Field
          label="Spec"
          hint={
            specToStart
              ? "Markdown with the sections Goal, Scope and Proof criteria. A build task needs a spec before it can start: without one it waits in Ready until you write it on its Spec tab."
              : "Optional. Markdown with the sections Goal, Scope and Proof criteria."
          }
        >
          {(control) => (
            <Textarea
              {...control}
              rows={8}
              value={spec}
              onChange={(event) => {
                setSpec(event.currentTarget.value);
              }}
            />
          )}
        </Field>
      ) : null}
      <ActionError message={action.error} />
    </Modal>
  );
}
