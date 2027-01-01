import type { T3Question, T3Run } from "@fctry/core";
import { useId, useState } from "react";
import { Button, Textarea } from "../../components/index.ts";
import styles from "./AgentsPage.module.css";

type Request = NonNullable<T3Run["question"]>;
type Answers = Record<string, string | string[]>;
type Option = T3Question["options"][number];

interface Draft {
  question: T3Question;
  selected: string[];
  writing: boolean;
  text: string;
}

function valueOf(option: Option) {
  return option.value ?? option.label;
}

/** Leave ambiguous choices and requests that cannot be answered here in their thread. */
function supported(question: T3Question): boolean {
  const values = question.options.map(valueOf);
  const minimum = question.minSelections ?? 1;
  return (
    (question.multiSelect === true || minimum === 1) &&
    (question.allowCustomAnswer !== false || values.length >= minimum) &&
    values.every((value) => value.trim() !== "" && !value.includes("\0")) &&
    new Set(values).size === values.length
  );
}

function initialDraft(question: T3Question): Draft {
  const initial = question.initialAnswer;
  const selected =
    initial !== undefined && question.options.some((o) => valueOf(o) === initial) ? [initial] : [];
  const text = selected.length === 0 && question.allowCustomAnswer !== false ? (initial ?? "") : "";
  return { question, selected, text, writing: question.options.length === 0 || text !== "" };
}

/** Only free text is trimmed. Option values and question IDs belong to T3 Code. */
function valuesOf({ question, selected, writing, text }: Draft): string[] {
  if (!writing) return selected;
  const lines = question.multiSelect ? text.split("\n") : [text];
  return [...selected, ...lines.map((line) => line.trim()).filter(Boolean)];
}

function answersOf(drafts: Draft[]): Answers | null {
  const entries: [string, string | string[]][] = [];
  for (const draft of drafts) {
    const { question } = draft;
    const values = valuesOf(draft);
    if (draft.writing && question.options.length > 0 && !draft.text.trim()) return null;
    if (question.required === false && values.length === 0) continue;
    if (
      values.length < (question.minSelections ?? 1) ||
      new Set(values).size !== values.length ||
      values.some((value) => value.includes("\0"))
    )
      return null;
    const [first] = values;
    if (first === undefined) return null;
    entries.push([question.id, question.multiSelect ? values : first]);
  }
  return Object.fromEntries(entries);
}

/** Mounted for one run and request. Refreshing that request preserves the human's edits. */
export function T3Questions({
  request,
  sending,
  stale,
  disabled,
  onAnswer,
}: {
  request: Request;
  sending: boolean;
  stale: boolean;
  disabled: boolean;
  onAnswer: (answers: Answers) => void;
}) {
  const [drafts, setDrafts] = useState(() => request.questions.map(initialDraft));
  const ids = new Set(request.questions.map((q) => q.id));
  if (ids.size !== request.questions.length || !request.questions.every(supported)) {
    return <p className={styles.approval}>Open the thread in T3 Code to answer this request.</p>;
  }
  const answers = answersOf(drafts);
  return (
    <form
      className={styles.approval}
      aria-label="T3 Code questions"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <h3 className={styles.approvalLead}>T3 Code needs your input</h3>
      {stale ? (
        <p className={styles.runError} role="alert">
          Could not verify the current task and run. Refresh before sending your reply.
        </p>
      ) : null}
      {drafts.map((draft) => (
        <Question
          key={draft.question.id}
          draft={draft}
          disabled={sending || disabled}
          onChange={(next) => {
            setDrafts(drafts.map((d) => (d === draft ? next : d)));
          }}
        />
      ))}
      <div className={styles.options}>
        <Button
          disabled={sending || disabled || stale || answers === null}
          onClick={() => {
            if (answers !== null && !sending && !disabled && !stale) onAnswer(answers);
          }}
        >
          {sending ? "Sending…" : drafts.length > 1 ? "Send answers" : "Send answer"}
        </Button>
      </div>
    </form>
  );
}

function Question({
  draft,
  disabled,
  onChange,
}: {
  draft: Draft;
  disabled: boolean;
  onChange: (draft: Draft) => void;
}) {
  const name = useId();
  const hint = useId();
  const { question, selected, writing, text } = draft;
  const { header, multiSelect, options, required } = question;
  const values = valuesOf(draft);
  const minimum = question.minSelections ?? 1;
  const type = multiSelect ? "checkbox" : "radio";
  const title = question.question || header;
  const instructions = [
    header !== title && header,
    required === false ? "Optional" : "Required",
    multiSelect ? "Choose at least " + String(minimum) : options.length > 0 && "Choose one",
    writing && multiSelect && "One answer per line",
  ].filter(Boolean);

  function choose(value: string, checked: boolean) {
    const next = checked ? [...selected, value] : selected.filter((item) => item !== value);
    onChange({
      ...draft,
      selected: multiSelect ? next : [value],
      writing: !!multiSelect && writing,
    });
  }

  return (
    <fieldset className={styles.question} disabled={disabled} aria-describedby={hint}>
      <legend className={styles.approvalTitle}>{title}</legend>
      <p className={styles.status} id={hint}>
        {instructions.join(" · ")}
      </p>
      {options.map((option) => (
        <label key={valueOf(option)} className={styles.choice}>
          <input
            type={type}
            name={name}
            checked={selected.includes(valueOf(option))}
            onChange={(event) => {
              choose(valueOf(option), event.target.checked);
            }}
          />
          <span>
            {option.label}
            {option.description && <span className={styles.status}>{option.description}</span>}
            {option.preview && <code>{option.preview}</code>}
          </span>
        </label>
      ))}
      {options.length > 0 && question.allowCustomAnswer !== false ? (
        <label className={styles.choice}>
          <input
            type={type}
            name={name}
            checked={writing}
            onChange={(event) => {
              onChange({
                ...draft,
                selected: multiSelect ? selected : [],
                writing: event.target.checked,
              });
            }}
          />
          Write your own
        </label>
      ) : null}
      {options.length > 0 && required === false && !multiSelect ? (
        <label className={styles.choice}>
          <input
            type="radio"
            name={name}
            checked={!writing && selected.length === 0}
            onChange={() => {
              onChange({ ...draft, selected: [], writing: false });
            }}
          />
          Skip this question
        </label>
      ) : null}
      {writing ? (
        <Textarea
          aria-label={options.length > 0 ? "Custom answer" : title}
          aria-describedby={hint}
          className={styles.reply}
          value={text}
          onChange={(event) => {
            onChange({ ...draft, text: event.target.value });
          }}
        />
      ) : null}
      {new Set(values).size !== values.length ? (
        <p className={styles.runError} role="alert">
          Use each answer only once.
        </p>
      ) : null}
    </fieldset>
  );
}
