import type { TaskDetail } from "@fctry/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Field, Input, Select, TextButton, Textarea } from "../../components/index.ts";
import { Modal } from "../../lib/Modal.tsx";
import { CopyBlock } from "../settings/AdminLayout.tsx";
import { TaskAgentActions } from "./TaskAgentActions.tsx";
import styles from "./ChangeComments.module.css";

interface Location {
  path: string;
  line: string;
  side: "before" | "after" | "file";
}

export type CommentOnChange = (location: Location) => void;

interface Comment extends Location {
  id: number;
  changeKey: string | null;
  runId: string | undefined;
  body: string;
}

function reference(comment: Location) {
  const name = JSON.stringify(comment.path);
  return comment.line ? `${name}, line ${comment.line} (${comment.side} change)` : name;
}

function Editor({
  initial,
  onSave,
  onClose,
}: {
  initial: Comment;
  onSave: (value: Comment) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [submitted, setSubmitted] = useState(false);
  const text = value.body.trim();
  const line = value.line.trim();
  const valid = !line || (/^[1-9]\d*$/.test(line) && Number.isSafeInteger(Number(line)));
  const submit = () => {
    setSubmitted(true);
    if (valid && text) onSave({ ...value, body: text, line });
  };
  return (
    <Modal
      title={initial.body ? "Edit comment" : "Comment on change"}
      sentence="Collect feedback on this task. Review the message before sending it to the agent."
      onClose={onClose}
      onSubmit={submit}
      buttons={<Button type="submit">{initial.body ? "Save comment" : "Add to draft"}</Button>}
    >
      <p className={styles.path}>{value.path}</p>
      <Field label="Comment" {...(submitted && !text ? { error: "Write a comment." } : {})}>
        {(control) => (
          <Textarea
            {...control}
            autoFocus
            rows={4}
            value={value.body}
            onChange={(event) => {
              setValue({ ...value, body: event.currentTarget.value });
            }}
          />
        )}
      </Field>
      {value.side !== "file" ? (
        <div className={styles.line}>
          <Field
            label="Line (optional)"
            {...(submitted && !valid ? { error: "Use a positive line number." } : {})}
          >
            {(control) => (
              <Input
                {...control}
                inputMode="numeric"
                value={value.line}
                onChange={(event) => {
                  setValue({ ...value, line: event.currentTarget.value });
                }}
              />
            )}
          </Field>
          <Field label="Version">
            {(control) => (
              <Select
                {...control}
                value={value.side}
                disabled={!line}
                onChange={(event) => {
                  setValue({
                    ...value,
                    side: event.currentTarget.value === "before" ? "before" : "after",
                  });
                }}
              >
                <option value="before">Before change</option>
                <option value="after">After change</option>
              </Select>
            )}
          </Field>
        </div>
      ) : null}
    </Modal>
  );
}

/** The route keys TaskDetail by task. Keep comments while changing tabs, filters and files.
 * The draft never contains a diff body and never creates feedback, PR comments or review events. */
export function useChangeComments(task: TaskDetail, changeKey: string | null) {
  const [comments, setComments] = useState<Comment[]>([]);
  const [editor, setEditor] = useState<Comment | null>(null);
  const [receipt, setReceipt] = useState("");
  const next = useRef(0);
  const runId = task.agent?.runId;
  const onComment = useCallback<CommentOnChange>(
    (location) => {
      setEditor({ ...location, id: next.current++, changeKey, runId, body: "" });
    },
    [changeKey, runId],
  );
  const count = comments.length;
  useEffect(() => {
    if (!count && !editor) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
    };
  }, [count, editor]);
  const changed = comments.some(
    (comment) => comment.changeKey !== changeKey || comment.runId !== runId,
  );
  const warning = changed
    ? "The diff or agent changed. Check the file references and recipient before sending."
    : null;
  const message = [
    `Feedback on the changes for ${task.id}. Check these locations against the current files.`,
    ...comments.map(
      (comment, index) => `${String(index + 1)}. ${reference(comment)}\n${comment.body}`,
    ),
  ].join("\n\n");
  const panel = (
    <>
      {receipt ? (
        <p role="status" className={styles.receipt}>
          {receipt}
        </p>
      ) : null}
      {count ? (
        <section aria-label="Draft comments" className={styles.panel}>
          <div className={styles.head}>
            <strong>
              {count} {count === 1 ? "draft comment" : "draft comments"}
            </strong>
            <TaskAgentActions
              task={task}
              draft={{
                text: message,
                warning,
                onSent: (confirmation) => {
                  setReceipt(confirmation);
                  setComments([]);
                },
              }}
            />
          </div>
          <p className="t-meta">
            Drafts stay here until you leave the task. Only the paths, line references and your
            comments go into the message.
          </p>
          {warning ? <p role="status">{warning}</p> : null}
          <ol className={styles.list}>
            {comments.map((comment) => (
              <li className={styles.item} key={comment.id}>
                <div className={styles.head}>
                  <span className={styles.path}>{reference(comment)}</span>
                  <TextButton
                    aria-label={`Edit comment on ${reference(comment)}`}
                    onClick={() => {
                      setEditor(comment);
                    }}
                  >
                    Edit
                  </TextButton>
                  <TextButton
                    aria-label={`Remove comment on ${reference(comment)}`}
                    onClick={() => {
                      setComments(comments.filter((entry) => entry !== comment));
                    }}
                  >
                    Remove
                  </TextButton>
                </div>
                <p>{comment.body}</p>
              </li>
            ))}
          </ol>
          <details>
            <summary>Copy for another agent</summary>
            <CopyBlock label="Draft message" text={message} />
          </details>
        </section>
      ) : null}
      {editor ? (
        <Editor
          initial={editor}
          key={editor.id}
          onClose={() => {
            setEditor(null);
          }}
          onSave={(value) => {
            setComments((previous) =>
              editor.body
                ? previous.map((item) => (item.id === editor.id ? value : item))
                : [...previous, value],
            );
            setReceipt("");
            setEditor(null);
          }}
        />
      ) : null}
    </>
  );
  return { panel, onComment };
}
