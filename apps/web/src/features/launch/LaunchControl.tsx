import { withSteering, type Launcher } from "@fctry/core";
import { useState } from "react";
import { ActionMenu, TextButton } from "../../components/index.ts";
import type { CopyText } from "../settings/AdminLayout.tsx";
import { CopyLaunchDialog, type ResolveCopy } from "./CopyLaunchDialog.tsx";
import { SteeringPrompt } from "./SteeringPrompt.tsx";
import type { InactiveRuntime } from "./runtime.ts";
import styles from "./LaunchControl.module.css";

export interface LaunchControlProps {
  taskId: string;
  /** The launchers `agent.start` accepts for the task, in menu order. */
  launchers: readonly Launcher[];
  /** The role has a runtime (herdr or headless): launchers start agents; else the copy field. */
  managed: boolean;
  inactive?: InactiveRuntime | undefined;
  destination?: string | undefined;
  /** The launcher the copy field opens with. */
  preferred: string;
  /** Renders a launcher for the copy field and `Copy prompt`; must keep its identity. */
  resolveCopy: ResolveCopy;
  /** Writes a prompt to the clipboard; the default is the browser's. */
  copy?: CopyText;
  onLaunch: (launcher: string, steering: string) => void;
  disabled?: boolean;
}

/**
 * `Start agent` offers launchers for the task's runtime, each with a separate copy action.
 * Without a runtime, open the prompt and working directory for a manual start.
 */
export function LaunchControl(props: LaunchControlProps) {
  const { taskId, launchers, managed, disabled = false } = props;
  const copy = props.copy ?? ((text: string) => navigator.clipboard.writeText(text));
  /** The launcher the copy field is open with; null while it is closed. */
  const [copying, setCopying] = useState<string | null>(null);
  const [copied, setCopied] = useState("");
  const [steering, setSteering] = useState("");
  const dialog =
    copying === null ? null : (
      <CopyLaunchDialog
        taskId={taskId}
        launchers={launchers}
        initial={copying}
        initialSteering={steering}
        resolve={props.resolveCopy}
        managed={managed}
        inactive={props.inactive}
        onClose={() => {
          setCopying(null);
        }}
      />
    );

  if (!managed) {
    return (
      <>
        <TextButton
          disabled={disabled}
          onClick={() => {
            setCopying(props.preferred);
          }}
        >
          Start agent
        </TextButton>
        {dialog}
      </>
    );
  }

  // A prompt that cannot be rendered or copied opens the copy field, which shows why or the text.
  function copyPrompt(launcher: Launcher, close: () => void) {
    props
      .resolveCopy(launcher)
      .then((target) => copy(withSteering(target.prompt, steering)))
      .then(
        () => {
          setCopied(`Prompt of ${launcher.title} copied.`);
        },
        () => {
          close();
          setCopying(launcher.id);
        },
      );
  }

  return (
    <>
      <ActionMenu
        trigger="Start agent"
        label={`Launchers for ${taskId}`}
        disabled={disabled}
        onOpen={() => {
          setCopied("");
          setSteering("");
        }}
      >
        {(close) => (
          <ul role="list" className={styles.list} aria-label={`Launchers for ${taskId}`}>
            <li className={styles.steering}>
              {props.destination ? <p className={styles.destination}>{props.destination}</p> : null}
              <SteeringPrompt
                value={steering}
                onChange={(value) => {
                  setSteering(value);
                  setCopied("");
                }}
              />
            </li>
            {launchers.map((launcher) => (
              <li key={launcher.id} className={styles.row}>
                <button
                  type="button"
                  className={styles.item}
                  onClick={() => {
                    close();
                    props.onLaunch(launcher.id, steering.trim());
                  }}
                >
                  {launcher.title}
                </button>
                <button
                  type="button"
                  className={styles.copy}
                  aria-label={`Copy prompt of ${launcher.title}`}
                  onClick={() => {
                    copyPrompt(launcher, close);
                  }}
                >
                  Copy prompt
                </button>
              </li>
            ))}
            <li className={styles.status} role="status">
              {copied}
            </li>
          </ul>
        )}
      </ActionMenu>
      {dialog}
    </>
  );
}
