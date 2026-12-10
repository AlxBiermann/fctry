import type { Launcher } from "@fctry/core";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { TextButton, textButtonClassName } from "../../components/index.ts";
import type { CopyText } from "../settings/AdminLayout.tsx";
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
  /** Renders a launcher for the copy field and `Copy prompt`; must keep its identity. */
  resolveCopy: ResolveCopy;
  /** Writes a prompt to the clipboard; the default is the browser's. */
  copy?: CopyText;
  onLaunch: (launcher: string) => void;
  onFocus: () => void;
  disabled?: boolean;
}

/**
 * `Launch agent` for a task. With herdr enabled a menu of the launchers, each starting an agent
 * (or prompting the live one) and each with `Copy prompt`, which starts nothing and puts the
 * rendered prompt on the clipboard; and `Focus in herdr` when the task has an agent there. Without
 * herdr the same button opens the copy field: the launcher's prompt and the working directory.
 */
export function LaunchControl(props: LaunchControlProps) {
  const { taskId, launchers, herdr, disabled = false } = props;
  const copy = props.copy ?? ((text: string) => navigator.clipboard.writeText(text));
  const [open, setOpen] = useState(false);
  /** The launcher the copy field is open with; null while it is closed. */
  const [copying, setCopying] = useState<string | null>(null);
  const [copied, setCopied] = useState("");
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);

  // The menu is fixed to the viewport so the board's scrolling column strip cannot clip it: below
  // its button, or above when the viewport has no room below.
  useLayoutEffect(() => {
    const button = toggle.current;
    const menu = list.current;
    if (!open || button === null || menu === null) return;
    const rect = button.getBoundingClientRect();
    const viewport = document.documentElement;
    const above =
      rect.bottom + menu.offsetHeight > viewport.clientHeight && rect.top > menu.offsetHeight;
    menu.style.setProperty("--menu-left", `${String(rect.left)}px`);
    menu.style.setProperty("--menu-right", `${String(viewport.clientWidth - rect.right)}px`);
    if (above) {
      menu.style.bottom = `calc(${String(viewport.clientHeight - rect.top)}px + 0.25rem)`;
    } else {
      menu.style.top = `calc(${String(rect.bottom)}px + 0.25rem)`;
    }
  }, [open]);

  // A click outside closes the menu; so does any scroll or resize, which would detach it.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && root.current?.contains(event.target) === true) return;
      setOpen(false);
    }
    function close() {
      setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const dialog =
    copying === null ? null : (
      <CopyLaunchDialog
        taskId={taskId}
        launchers={launchers}
        initial={copying}
        resolve={props.resolveCopy}
        herdr={herdr}
        onClose={() => {
          setCopying(null);
        }}
      />
    );

  if (!herdr) {
    return (
      <>
        <TextButton
          disabled={disabled}
          onClick={() => {
            setCopying(props.preferred);
          }}
        >
          Launch agent
        </TextButton>
        {dialog}
      </>
    );
  }

  // A prompt that cannot be rendered or copied opens the copy field, which shows why or the text.
  function copyPrompt(launcher: Launcher) {
    props
      .resolveCopy(launcher)
      .then((target) => copy(target.prompt))
      .then(
        () => {
          setCopied(`Prompt of ${launcher.title} copied.`);
        },
        () => {
          setOpen(false);
          setCopying(launcher.id);
        },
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
            setCopied("");
            setOpen(!open);
          }}
        >
          Launch agent
        </button>
        {open ? (
          <ul
            id={menuId}
            ref={list}
            role="list"
            className={styles.list}
            aria-label={`Launchers for ${taskId}`}
          >
            {launchers.map((launcher) => (
              <li key={launcher.id} className={styles.row}>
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
                <button
                  type="button"
                  className={styles.copy}
                  aria-label={`Copy prompt of ${launcher.title}`}
                  onClick={() => {
                    copyPrompt(launcher);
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
        ) : null}
      </div>
      {props.inHerdr ? (
        <TextButton disabled={disabled} onClick={props.onFocus}>
          Focus in herdr
        </TextButton>
      ) : null}
      {dialog}
    </>
  );
}
