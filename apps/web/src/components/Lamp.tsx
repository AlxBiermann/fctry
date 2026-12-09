import type { CheckStatus, LampState } from "@fctry/core";
import styles from "./Lamp.module.css";

/** The word that accompanies a lamp, so colour is never the only carrier of its state. */
export const LAMP_WORDS: Readonly<Record<LampState, string>> = {
  ok: "passed",
  fail: "failed",
  skip: "skipped",
  wait: "waiting",
  run: "running",
};

const STATUS_TO_LAMP: Readonly<Record<CheckStatus, LampState>> = {
  pass: "ok",
  fail: "fail",
  skip: "skip",
  wait: "wait",
  run: "run",
};

/** Maps a gate check status to its lamp state. */
export function lampStateOf(status: CheckStatus): LampState {
  return STATUS_TO_LAMP[status];
}

export interface LampProps {
  state: LampState;
  /** The check or criterion the lamp stands for; part of its text alternative. */
  label?: string;
  /** The whole gate is green: an `ok` lamp lights in `--go`. */
  green?: boolean;
}

/** A 0.78em square lamp. Its text alternative is a `title` and a visually hidden state word. */
export function Lamp({ state, label, green = false }: LampProps) {
  const word = LAMP_WORDS[state];
  const text = label === undefined ? word : `${label}: ${word}`;
  return (
    <span
      className={styles.lamp}
      data-s={state}
      data-green={green && state === "ok" ? "" : undefined}
      title={text}
    >
      <span className="visually-hidden">{text}</span>
    </span>
  );
}
