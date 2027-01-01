import type { AvailableAction, PluginActionResult } from "@fctry/core";
import { useState, type ReactNode } from "react";
import { Button, TextButton } from "../../components/index.ts";
import { useAction } from "../../lib/action.ts";
import type { KeyPrefix } from "../../lib/events.ts";
import { Modal } from "../../lib/Modal.tsx";
import { rpc } from "../../lib/rpc.ts";
import { roleLine } from "../agents/runs.ts";
import { viaHerdr } from "./herdrError.tsx";
import { SteeringDialog } from "./SteeringPrompt.tsx";

/** What a click on a plugin action names: the plugin, the action and how to ask. */
export type ActionRef = AvailableAction;

/**
 * The outcome of a finished action as one sentence: the daemon's message (`The command failed.
 * Its terminal is still open in herdr.`), the lines a plugin command answered, or the exit code.
 * `failed` marks it as an error.
 */
export function actionOutcome(
  title: string,
  result: PluginActionResult,
): { text: string; failed: boolean } {
  if (result.message !== null) return { text: result.message, failed: true };
  if (result.exitCode !== null && result.exitCode !== 0) {
    return { text: `${title} failed with exit code ${String(result.exitCode)}.`, failed: true };
  }
  if ((result.via === "command" || result.via === "agent") && result.lines.length > 0) {
    return { text: result.lines.join(" "), failed: false };
  }
  if (result.via === "agent") return { text: "Agent started.", failed: false };
  return {
    text: `${title} finished with exit code ${String(result.exitCode ?? 0)}.`,
    failed: false,
  };
}

/** What an action runs on: a task, or the board of a project (null: every project). */
type ActionTarget = { task: string } | { project: string | null };

export interface PluginActions {
  /** Runs an action on a task, after the confirmation dialog when the action asks for one. */
  request: (taskId: string, action: ActionRef) => void;
  /** Runs a board action for `project` (null: every project), confirming first when it asks. */
  requestBoard: (project: string | null, action: ActionRef) => void;
  pending: boolean;
  /** Why the last action failed, as sentences; null otherwise. */
  error: string | null;
  /** The outcome of the last action that succeeded. */
  status: string | null;
  /** The confirmation dialog while it is open; place it once in the page. */
  dialog: ReactNode;
}

/** Plugin actions run by the human at the UI through `plugin.action`. */
export function usePluginActions(refresh: readonly KeyPrefix[]): PluginActions {
  const action = useAction(refresh);
  const launch = useAction(refresh);
  const [asking, setAsking] = useState<{ target: ActionTarget; action: ActionRef } | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  async function perform(target: ActionTarget, ref: ActionRef, steering?: string) {
    setStatus(null);
    const where =
      "task" in target
        ? { task: target.task }
        : target.project === null
          ? {}
          : { project: target.project };
    const result = await viaHerdr(() =>
      rpc("plugin.action", {
        plugin: ref.plugin,
        action: ref.id,
        ...where,
        ...(steering && { steering }),
        ...(ref.agent && { expectedAgent: { role: ref.agent.role, runtime: ref.agent.runtime } }),
      }),
    );
    const outcome = actionOutcome(ref.title, result);
    if (outcome.failed) throw new Error(outcome.text);
    setStatus(outcome.text);
  }

  function ask(target: ActionTarget, ref: ActionRef) {
    if (ref.confirm || ref.via === "agent") setAsking({ target, action: ref });
    else action.run(() => perform(target, ref));
  }

  const on =
    asking === null
      ? ""
      : "task" in asking.target
        ? ` on ${asking.target.task}`
        : asking.target.project === null
          ? " for every project"
          : ` for ${asking.target.project}`;
  const agent = asking?.action.agent;
  const dialog =
    asking === null ? null : asking.action.via === "agent" && "task" in asking.target ? (
      <SteeringDialog
        taskId={asking.target.task}
        actionTitle={asking.action.title}
        title={
          agent
            ? `Start with the prompt from the ${asking.action.plugin} plugin.`
            : `The ${asking.action.plugin} plugin will start an agent${on} using the runtime configured for its role.`
        }
        {...(agent && {
          target: {
            ...agent,
            destination: roleLine(
              agent,
              agent.providerName ? [{ id: agent.runtime, name: agent.providerName }] : undefined,
            ),
          },
        })}
        resume={false}
        onSubmit={(steering) =>
          launch.runAsync(() => perform(asking.target, asking.action, steering))
        }
        onClose={() => {
          setAsking(null);
        }}
      />
    ) : (
      <Modal
        title={
          "task" in asking.target
            ? `${asking.action.title} for ${asking.target.task}`
            : asking.action.title
        }
        sentence={`This runs the ${asking.action.title} command of the ${asking.action.plugin} plugin${on}.`}
        onSubmit={() => {
          setAsking(null);
          action.run(() => perform(asking.target, asking.action));
        }}
        onClose={() => {
          setAsking(null);
        }}
        buttons={
          <Button type="submit" autoFocus>
            {asking.action.title}
          </Button>
        }
      >
        {null}
      </Modal>
    );

  return {
    request: (taskId, ref) => {
      ask({ task: taskId }, ref);
    },
    requestBoard: (project, ref) => {
      ask({ project }, ref);
    },
    pending: action.pending || launch.pending,
    error: action.error,
    status: action.error === null ? status : null,
    dialog,
  };
}

export interface PluginActionButtonsProps {
  taskId: string;
  actions: readonly AvailableAction[];
  onRequest: (taskId: string, action: ActionRef) => void;
  disabled?: boolean;
}

/** A task's plugin actions as text buttons. */
export function PluginActionButtons({
  taskId,
  actions,
  onRequest,
  disabled = false,
}: PluginActionButtonsProps) {
  return actions.map((action) => (
    <TextButton
      key={`${action.plugin}/${action.id}`}
      disabled={disabled}
      onClick={() => {
        onRequest(taskId, action);
      }}
    >
      {action.title}
    </TextButton>
  ));
}
