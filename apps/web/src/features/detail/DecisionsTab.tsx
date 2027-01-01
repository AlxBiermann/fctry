import type { Decision } from "@fctry/core";
import { useState, type SubmitEvent } from "react";
import { Button, Field, Table, TextButton, Textarea } from "../../components/index.ts";
import { ActionError, errorMessage } from "../settings/AdminLayout.tsx";
import styles from "./TaskDetail.module.css";
import type { DecisionList } from "./types.ts";

const KIND_WORDS: Readonly<Record<Decision["kind"], string>> = {
  decision: "decision",
  term: "term",
  adr: "ADR",
};

export interface DecisionsTabProps {
  decisions: DecisionList | undefined;
  /** Answers an open question; absent where the human cannot answer (a finished task). */
  onAnswer?: ((decisionId: string, answer: string) => Promise<void>) | undefined;
}

/** An open question of the agent with its recommended answer and a field for the human's. */
function OpenQuestion({
  question,
  onAnswer,
}: {
  question: Decision;
  onAnswer: DecisionsTabProps["onAnswer"];
}) {
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (sending || onAnswer === undefined) return;
    const text = answer.trim();
    if (text === "") {
      setFieldError(
        question.recommended === null
          ? "Write an answer before submitting."
          : "Write an answer or use the recommended one.",
      );
      return;
    }
    setSending(true);
    setError(null);
    try {
      await onAnswer(question.id, text);
    } catch (failure) {
      setError(errorMessage(failure));
      setSending(false);
    }
  }

  return (
    <li className={styles.question}>
      <form onSubmit={(event) => void submit(event)} noValidate className={styles.questionForm}>
        <p className={styles.questionText}>{question.question}</p>
        {question.recommended === null ? null : (
          <p className={styles.recommended}>
            <span className={styles.recommendedLabel}>Recommended: </span>
            {question.recommended}
          </p>
        )}
        {onAnswer === undefined ? null : (
          <>
            <Field label="Your answer" {...(fieldError === null ? {} : { error: fieldError })}>
              {(control) => (
                <Textarea
                  {...control}
                  rows={3}
                  readOnly={sending}
                  value={answer}
                  onChange={(event) => {
                    setAnswer(event.target.value);
                    setFieldError(null);
                  }}
                />
              )}
            </Field>
            <ActionError message={error} />
            <div className={styles.questionButtons}>
              <Button type="submit" disabled={sending}>
                Answer
              </Button>
              {question.recommended === null ? null : (
                <TextButton
                  disabled={sending}
                  onClick={() => {
                    setAnswer(question.recommended ?? "");
                    setFieldError(null);
                  }}
                >
                  Use recommended
                </TextButton>
              )}
            </div>
          </>
        )}
      </form>
    </li>
  );
}

/**
 * The questions on a task: the open ones first, each to answer, then the decisions,
 * terms and ADRs, newest first.
 */
export function DecisionsTab({ decisions, onAnswer }: DecisionsTabProps) {
  if (decisions === undefined) {
    return <p className="t-meta">Loading decisions.</p>;
  }
  const open = decisions
    .filter((decision) => decision.answer === null)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const rows = decisions
    .filter((decision) => decision.answer !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <div className={styles.decisions}>
      {open.length === 0 ? null : (
        <section aria-labelledby="open-questions" className={styles.decisions}>
          <h2 id="open-questions" className={styles.sectionTitle}>
            {open.length === 1
              ? "1 question waits for your answer"
              : `${String(open.length)} questions wait for your answer`}
          </h2>
          <ul role="list" className={styles.questions}>
            {open.map((question) => (
              <OpenQuestion key={question.id} question={question} onAnswer={onAnswer} />
            ))}
          </ul>
        </section>
      )}
      <Table<Decision>
        caption="Decisions"
        rows={rows}
        rowKey={(decision) => decision.id}
        empty="Answers and decisions will appear here."
        columns={[
          { key: "kind", header: "Kind", cell: (decision) => KIND_WORDS[decision.kind] },
          { key: "question", header: "Question", cell: (decision) => decision.question ?? "none" },
          { key: "answer", header: "Answer", cell: (decision) => decision.answer },
          { key: "ref", header: "Ref", machine: true, cell: (decision) => decision.ref ?? "none" },
        ]}
      />
    </div>
  );
}
