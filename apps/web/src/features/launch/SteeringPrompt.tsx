import { runtimePluginId, type AgentRuntimeId, type SessionRole } from "@fctry/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button, Field, Textarea, textButtonClassName } from "../../components/index.ts";
import { Modal } from "../../lib/Modal.tsx";
import { withProject } from "../../lib/project.ts";
import { errorText, rpcQuery } from "../../lib/rpc.ts";
import { needsYou, roleLine } from "../agents/runs.ts";
import { runHref } from "../cards/link.tsx";
import { LaunchError } from "./herdrError.tsx";

export function SteeringPrompt({
  value,
  onChange,
  readOnly = false,
}: {
  value: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
}) {
  return (
    <Field label="Steering prompt (optional)">
      {(control) => (
        <Textarea
          {...control}
          rows={3}
          style={{ minHeight: "var(--target)" }}
          value={value}
          readOnly={readOnly}
          placeholder="What should the agent focus on first?"
          onChange={(event) => {
            onChange(event.currentTarget.value);
          }}
        />
      )}
    </Field>
  );
}

interface Destination {
  projectId: string;
  runtime: AgentRuntimeId;
  role: SessionRole;
  destination?: string;
}

/** Some runtimes need approval before they can acknowledge a launch. Keep the draft open. */
function LaunchStatus({ taskId, target }: { taskId: string; target: Destination }) {
  const runs = useQuery(rpcQuery("agent.list", { id: taskId }));
  const waiting = runs.data?.find(
    (run) =>
      run.taskId === taskId &&
      run.projectId === target.projectId &&
      run.role === target.role &&
      run.runtime === target.runtime &&
      needsYou(run),
  );
  return (
    <p className="t-meta" role="status">
      {waiting ? (
        <>
          The agent needs your input.{" "}
          <a href={runHref(waiting.id, target.projectId)} target="_blank" rel="noopener noreferrer">
            View request in Agents (new tab)
          </a>
        </>
      ) : (
        "Waiting for launch confirmation. Keep this page open."
      )}
    </p>
  );
}

/** For direct actions that have neither a task picker nor a launcher menu. */
export function SteeringDialog({
  taskId,
  title,
  actionTitle,
  target,
  resume,
  onSubmit,
  onClose,
}: {
  taskId: string;
  title: string;
  /** A plugin action has its own confirmation title and puts focus on Cancel. */
  actionTitle?: string;
  /** Direct launches have a confirmed destination. The Agents console owns its own resume. */
  target?: Destination;
  resume: boolean;
  onSubmit: (steering: string) => Promise<void> | void;
  onClose: () => void;
}) {
  const [steering, setSteering] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const verb = resume ? "Resume agent" : "Start agent";

  useEffect(() => {
    if (!pending) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
    };
  }, [pending]);

  async function submit() {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError(null);
    try {
      const result = onSubmit(steering.trim());
      if (result !== undefined) await result;
      onClose();
    } catch (failure) {
      setError(errorText(failure));
      setPending(false);
      submitting.current = false;
    }
  }

  return (
    <Modal
      title={`${actionTitle ?? verb} for ${taskId}`}
      cancelFirst={actionTitle !== undefined}
      sentence={
        target === undefined ? title : `${target.destination ?? roleLine(target)} · ${title}`
      }
      busy={pending}
      onClose={onClose}
      onSubmit={() => void submit()}
      buttons={
        <>
          <Button type="submit" disabled={pending}>
            {pending ? (resume ? "Resuming…" : "Starting…") : verb}
          </Button>
          {target && runtimePluginId(target.runtime) && error !== null ? (
            <a
              className={textButtonClassName}
              href={withProject("/settings/agents", target.projectId)}
              target="_blank"
              rel="noopener noreferrer"
            >
              Agent settings (new tab)
            </a>
          ) : null}
        </>
      }
    >
      <SteeringPrompt value={steering} onChange={setSteering} readOnly={pending} />
      {pending && target ? <LaunchStatus taskId={taskId} target={target} /> : null}
      <LaunchError message={error} />
    </Modal>
  );
}
