import { withSteering, type Launcher } from "@fctry/core";
import { useEffect, useState } from "react";
import { Field, Select } from "../../components/index.ts";
import { errorText } from "../../lib/rpc.ts";
import { Modal } from "../../lib/Modal.tsx";
import { ActionError, CopyBlock } from "../settings/AdminLayout.tsx";
import { SteeringPrompt } from "./SteeringPrompt.tsx";
import type { InactiveRuntime } from "./runtime.ts";

/** What an agent needs to start by hand: the rendered prompt and the directory to run it in. */
export interface CopyTarget {
  prompt: string;
  cwd: string;
}

/** Renders a launcher for the task; rejects with a sentence when the prompt cannot be filled. */
export type ResolveCopy = (launcher: Launcher) => Promise<CopyTarget>;

export const COPY_LAUNCH_SENTENCE =
  "No runtime is enabled for this role. Open your agent in the working directory and give it this prompt, or choose a runtime in Settings, Agents.";

/** The sentence of the copy field of `Copy prompt`, chosen over a launch into a runtime. */
export const COPY_PROMPT_SENTENCE =
  "fctry starts no agent here. Open your agent in the working directory and give it this prompt.";

export interface CopyLaunchDialogProps {
  taskId: string;
  launchers: readonly Launcher[];
  /** The launcher chosen when the dialog opens. */
  initial: string;
  initialSteering?: string | undefined;
  /** Must keep its identity while the dialog is open. */
  resolve: ResolveCopy;
  /** A runtime could start the agent: this is the copy field of `Copy prompt`, not of a launch. */
  managed?: boolean;
  inactive?: InactiveRuntime | undefined;
  onClose: () => void;
}

type Resolved = { launcher: Launcher } & ({ target: CopyTarget } | { error: string });

/**
 * The copy field: launcher choice, prompt and directory. It replaces a launch for a role without a
 * runtime, and otherwise shows a prompt `Copy prompt` could not put on the clipboard.
 */
export function CopyLaunchDialog({
  taskId,
  launchers,
  initial,
  initialSteering = "",
  resolve,
  managed = false,
  inactive,
  onClose,
}: CopyLaunchDialogProps) {
  const [chosen, setChosen] = useState(initial);
  const [steering, setSteering] = useState(initialSteering);
  const launcher = launchers.find((entry) => entry.id === chosen) ?? launchers[0];
  const [resolved, setResolved] = useState<Resolved | null>(null);

  useEffect(() => {
    if (launcher === undefined) return;
    let live = true;
    resolve(launcher).then(
      (target) => {
        if (live) setResolved({ launcher, target });
      },
      (error: unknown) => {
        if (live) setResolved({ launcher, error: errorText(error) });
      },
    );
    return () => {
      live = false;
    };
  }, [launcher, resolve]);

  const shown = resolved?.launcher === launcher ? resolved : null;

  return (
    <Modal
      title={`Copy prompt for ${taskId}`}
      wide
      sentence={
        managed ? (
          COPY_PROMPT_SENTENCE
        ) : inactive ? (
          <>
            The {inactive.name} plugin is inactive. Copy the prompt or{" "}
            <a href={inactive.href} target="_blank" rel="noopener noreferrer">
              review the plugin in a new tab
            </a>
            .
          </>
        ) : (
          COPY_LAUNCH_SENTENCE
        )
      }
      onClose={onClose}
    >
      {launchers.length > 1 && launcher !== undefined ? (
        <Field label="Launcher">
          {(control) => (
            <Select
              {...control}
              value={launcher.id}
              onChange={(event) => {
                setChosen(event.target.value);
              }}
            >
              {launchers.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.title}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
      {launcher === undefined ? (
        <ActionError message="There is no launcher. Add one on the Settings page, then launch again." />
      ) : shown === null ? (
        <p className="t-meta" role="status">
          Reading the task.
        </p>
      ) : "error" in shown ? (
        <ActionError message={shown.error} />
      ) : (
        <>
          <SteeringPrompt value={steering} onChange={setSteering} />
          <CopyBlock label="Prompt" text={withSteering(shown.target.prompt, steering)} />
          <CopyBlock label="Working directory" text={shown.target.cwd} />
        </>
      )}
    </Modal>
  );
}
