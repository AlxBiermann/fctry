import type { PluginButtonState } from "@fctry/core";
import { useState } from "react";
import { TextButton } from "../../components/index.ts";
import { ActionError, errorMessage } from "../settings/AdminLayout.tsx";
import styles from "./PluginDetailPage.module.css";

/** Runs a button's command with the input `{}` as the human at the page; resolves with its result. */
export type RunButton = (command: string) => Promise<unknown>;

/** The sentence shown after a button's command succeeded: its string `message`, else `Done.`. */
export function buttonMessage(result: unknown): string {
  if (typeof result === "object" && result !== null && "message" in result) {
    const { message } = result;
    if (typeof message === "string" && message.trim() !== "") return message;
  }
  return "Done.";
}

type Outcome = { ok: true; text: string } | { ok: false; text: string };

/**
 * The plugin's declared buttons. Each runs its command on its own, with its own busy state, and
 * shows the command's message or its error under it. While none can run for the same reason
 * (the plugin is not loaded), that reason shows once above them.
 */
export function PluginButtons({
  buttons,
  onRun,
}: {
  buttons: readonly PluginButtonState[];
  onRun: RunButton;
}) {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  /** The last outcome per command; null while a new run is under way. */
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, Outcome | null>>>({});
  const reasons = new Set(buttons.map((button) => button.reason));
  const shared =
    buttons.every((button) => !button.available) && reasons.size === 1
      ? ([...reasons][0] ?? null)
      : null;

  function run(command: string) {
    setBusy((current) => new Set(current).add(command));
    setOutcomes((current) => ({ ...current, [command]: null }));
    void onRun(command)
      .then(
        (result): Outcome => ({ ok: true, text: buttonMessage(result) }),
        (reason: unknown): Outcome => ({ ok: false, text: errorMessage(reason) }),
      )
      .then((outcome) => {
        setOutcomes((current) => ({ ...current, [command]: outcome }));
        setBusy((current) => {
          const next = new Set(current);
          next.delete(command);
          return next;
        });
      });
  }

  return (
    <div className={styles.buttons}>
      {shared === null ? null : <p className={styles.empty}>{shared}</p>}
      <ul role="list" className={styles.buttonList}>
        {buttons.map((button) => {
          const outcome = outcomes[button.command];
          const helpId = `button-help-${button.command}`;
          return (
            <li key={button.command} className={styles.button}>
              <div className={styles.buttonRow}>
                <TextButton
                  disabled={!button.available || busy.has(button.command)}
                  aria-describedby={button.help === null ? undefined : helpId}
                  onClick={() => {
                    run(button.command);
                  }}
                >
                  {busy.has(button.command) ? `${button.title}…` : button.title}
                </TextButton>
                {button.help === null ? null : (
                  <span id={helpId} className={styles.quietLine}>
                    {button.help}
                  </span>
                )}
              </div>
              {shared === null && button.reason !== null ? (
                <p className={styles.quietLine}>{button.reason}</p>
              ) : null}
              <p role="status" className={styles.buttonResult}>
                {outcome?.ok === true ? outcome.text : null}
              </p>
              {outcome?.ok === false ? <ActionError message={outcome.text} /> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
