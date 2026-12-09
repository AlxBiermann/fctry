import type { AvailableAction, PluginActionResult } from "@fctry/core";
import { useState, type ReactNode } from "react";
import { Button, TextButton } from "../../components/index.ts";
import { useAction } from "../../lib/action.ts";
import type { KeyPrefix } from "../../lib/events.ts";
import { Modal } from "../../lib/Modal.tsx";
import { rpc } from "../../lib/rpc.ts";
import { viaHerdr } from "./herdrError.tsx";

/** What a click on a plugin action names: the plugin, the action and how to ask. */
export type ActionRef = Pick<AvailableAction, "plugin" | "id" | "title" | "confirm">;

/**
 * The outcome of a finished action as one sentence: the daemon's message (`The command failed.
 * Its terminal is still open in herdr.`) or the exit code. `failed` marks it as an error.
 */
export function actionOutcome(
  title: string,
  result: PluginActionResult,
): { text: string; failed: boolean } {
  if (result.message !== null) return { text: result.message, failed: true };
  if (result.exitCode !== null && result.exitCode !== 0) {
    return { text: `${title} failed with exit code ${String(result.exitCode)}.`, failed: true };
  }
  return {
    text: `${title} finished with exit code ${String(result.exitCode ?? 0)}.`,
    failed: false,
  };
}

export interface PluginActions {
  /** Runs an action on a task, after the confirmation dialog when the action asks for one. */
  request: (taskId: string, action: ActionRef) => void;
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
  const [asking, setAsking] = useState<{ taskId: string; action: ActionRef } | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  function run(taskId: string, ref: ActionRef) {
    setStatus(null);
    action.run(async () => {
      const result = await viaHerdr(() =>
        rpc("plugin.action", { plugin: ref.plugin, action: ref.id, task: taskId }),
      );
      const outcome = actionOutcome(ref.title, result);
      if (outcome.failed) throw new Error(outcome.text);
      setStatus(outcome.text);
    });
  }

  function request(taskId: string, ref: ActionRef) {
    if (ref.confirm) setAsking({ taskId, action: ref });
    else run(taskId, ref);
  }

  const dialog =
    asking === null ? null : (
      <Modal
        title={`${asking.action.title} for ${asking.taskId}`}
        sentence={`This runs the ${asking.action.title} command of the ${asking.action.plugin} plugin on ${asking.taskId}.`}
        onSubmit={() => {
          setAsking(null);
          run(asking.taskId, asking.action);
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
    request,
    pending: action.pending,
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
