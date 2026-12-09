import type { Launcher } from "@fctry/core";
import { useEffect, useId, useRef, useState } from "react";
import { TextButton, textButtonClassName } from "../../components/index.ts";
import { CopyLaunchDialog, type ResolveCopy } from "./CopyLaunchDialog.tsx";
import styles from "./LaunchControl.module.css";

export interface LaunchControlProps {
  taskId: string;
  /** The launchers `herdr.launch` accepts for the task, in menu order. */
  launchers: readonly Launcher[];
  /** herdr is enabled: launchers start agents; otherwise they give the copy field. */
  herdr: boolean;
  /** The task has an agent in herdr: `Focus in herdr` shows. */
  inHerdr: boolean;
  /** The launcher the copy field opens with. */
  preferred: string;
  /** Renders a launcher for the copy field; must keep its identity. */
  resolveCopy: ResolveCopy;
  onLaunch: (launcher: string) => void;
  onFocus: () => void;
  disabled?: boolean;
}

/**
 * `Launch agent` for a task. With herdr enabled a menu of the launchers, each starting an agent
 * (or prompting the live one), and `Focus in herdr` when the task has an agent there. Without
 * herdr the same button opens the copy field: the launcher's prompt and the working directory.
 */
export function LaunchControl(props: LaunchControlProps) {
  const { taskId, launchers, herdr, disabled = false } = props;
  const [open, setOpen] = useState(false);
  const [copying, setCopying] = useState(false);
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && root.current?.contains(event.target) === true) return;
      setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  if (!herdr) {
    return (
      <>
        <TextButton
          disabled={disabled}
          onClick={() => {
            setCopying(true);
          }}
        >
          Launch agent
        </TextButton>
        {copying ? (
          <CopyLaunchDialog
            taskId={taskId}
            launchers={launchers}
            initial={props.preferred}
            resolve={props.resolveCopy}
            onClose={() => {
              setCopying(false);
            }}
          />
        ) : null}
      </>
    );
  }

  return (
    <>
      <div
        ref={root}
        className={styles.menu}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !open) return;
          event.preventDefault();
          setOpen(false);
          toggle.current?.focus();
        }}
      >
        <button
          type="button"
          ref={toggle}
          className={textButtonClassName}
          disabled={disabled}
          aria-expanded={open}
          aria-controls={menuId}
          onClick={() => {
            setOpen(!open);
          }}
        >
          Launch agent
        </button>
        {open ? (
          <ul
            id={menuId}
            role="list"
            className={styles.list}
            aria-label={`Launchers for ${taskId}`}
          >
            {launchers.map((launcher) => (
              <li key={launcher.id}>
                <button
                  type="button"
                  className={styles.item}
                  onClick={() => {
                    setOpen(false);
                    props.onLaunch(launcher.id);
                  }}
                >
                  {launcher.title}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {props.inHerdr ? (
        <TextButton disabled={disabled} onClick={props.onFocus}>
          Focus in herdr
        </TextButton>
      ) : null}
    </>
  );
}
