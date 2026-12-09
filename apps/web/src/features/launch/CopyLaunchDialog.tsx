import type { Launcher } from "@fctry/core";
import { useEffect, useState } from "react";
import { Field, Select } from "../../components/index.ts";
import { errorText } from "../../lib/rpc.ts";
import { Modal } from "../../lib/Modal.tsx";
import { ActionError, CopyBlock } from "../settings/AdminLayout.tsx";

/** What an agent needs to start by hand: the rendered prompt and the directory to run it in. */
export interface CopyTarget {
  prompt: string;
  cwd: string;
}

/** Renders a launcher for the task; rejects with a sentence when the prompt cannot be filled. */
export type ResolveCopy = (launcher: Launcher) => Promise<CopyTarget>;

export const COPY_LAUNCH_SENTENCE =
  "herdr is off, so fctry does not start the agent. Open your agent in the working directory and give it this prompt.";

export interface CopyLaunchDialogProps {
  taskId: string;
  launchers: readonly Launcher[];
  /** The launcher chosen when the dialog opens. */
  initial: string;
  /** Must keep its identity while the dialog is open. */
  resolve: ResolveCopy;
  onClose: () => void;
}

type Resolved = { launcher: Launcher } & ({ target: CopyTarget } | { error: string });

/** The copy field that replaces a launch without herdr: launcher choice, prompt and directory. */
export function CopyLaunchDialog({
  taskId,
  launchers,
  initial,
  resolve,
  onClose,
}: CopyLaunchDialogProps) {
  const [chosen, setChosen] = useState(initial);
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
      title={`Launch agent for ${taskId}`}
      wide
      sentence={COPY_LAUNCH_SENTENCE}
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
          <CopyBlock label="Prompt" caption="prompt" text={shown.target.prompt} />
          <CopyBlock label="Working directory" caption="cwd" text={shown.target.cwd} />
        </>
      )}
    </Modal>
  );
}
