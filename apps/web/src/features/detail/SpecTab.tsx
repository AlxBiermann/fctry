import type { ProofCriterion, ProofList, SpecView } from "@fctry/core";
import { useState, type SubmitEvent } from "react";
import {
  Field,
  Input,
  Lamp,
  Markdown,
  Table,
  TextButton,
  Textarea,
} from "../../components/index.ts";
import { dateTime } from "./format.ts";
import { criterionStatuses } from "./proofs.ts";
import styles from "./SpecTab.module.css";

export interface SpecTabProps {
  spec: SpecView | undefined;
  proofs: ProofList | undefined;
  /** Saves the edited Markdown; `criteriaChanged` is the reason when frozen criteria change. */
  onSave?: ((markdown: string, criteriaChanged: string | null) => void) | undefined;
}

function SpecEditor({
  spec,
  onSave,
  onClose,
}: {
  spec: SpecView;
  onSave: (markdown: string, criteriaChanged: string | null) => void;
  onClose: () => void;
}) {
  const [markdown, setMarkdown] = useState(spec.markdown ?? "");
  const [reason, setReason] = useState("");
  function submit(event: SubmitEvent) {
    event.preventDefault();
    onSave(markdown, reason.trim() === "" ? null : reason.trim());
    onClose();
  }
  return (
    <form className={styles.editor} onSubmit={submit}>
      <Field
        label="Spec"
        hint="Sections in order: Goal, Scope, Proof criteria; then Decisions and Glossary if needed."
      >
        {(control) => (
          <Textarea
            {...control}
            machine
            rows={22}
            value={markdown}
            onChange={(event) => {
              setMarkdown(event.target.value);
            }}
          />
        )}
      </Field>
      {spec.frozenHash === null ? null : (
        <Field
          label="Why the proof criteria change"
          hint="The criteria are frozen. Fill this in only when you change the Proof criteria section."
        >
          {(control) => (
            <Input
              {...control}
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
              }}
            />
          )}
        </Field>
      )}
      <div className={styles.buttons}>
        <TextButton type="submit">Save spec</TextButton>
        <TextButton onClick={onClose}>Discard changes</TextButton>
      </div>
    </form>
  );
}

/** The spec rendered, its criteria with lamps, its freeze state, and an editor for a human. */
export function SpecTab({ spec, proofs, onSave }: SpecTabProps) {
  const [editing, setEditing] = useState(false);
  if (spec === undefined) return <p className={styles.quiet}>Loading the spec.</p>;
  if (editing && onSave !== undefined) {
    return (
      <SpecEditor
        spec={spec}
        onSave={onSave}
        onClose={() => {
          setEditing(false);
        }}
      />
    );
  }
  const states = new Map(
    proofs === undefined
      ? []
      : criterionStatuses(proofs).map((status) => [status.criterion.id, status.state]),
  );
  const criteria = spec.spec?.criteria ?? [];
  const proven =
    criteria.length > 0 && criteria.every((criterion) => states.get(criterion.id) === "ok");
  return (
    <div className={styles.spec}>
      <div className={styles.bar}>
        <p className={styles.quiet}>
          {spec.frozenAt === null ? "Not frozen" : `Frozen ${dateTime(spec.frozenAt)}`}
        </p>
        {onSave === undefined ? null : (
          <TextButton
            onClick={() => {
              setEditing(true);
            }}
          >
            {spec.markdown === null ? "Write spec" : "Edit spec"}
          </TextButton>
        )}
      </div>
      {spec.problems.length === 0 ? null : (
        <div className={styles.problems} role="note" aria-label="Spec problems">
          <p className={styles.problemsTitle}>The spec is not valid yet.</p>
          <ul>
            {spec.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
      {criteria.length === 0 ? null : (
        <Table<ProofCriterion>
          caption="Proof criteria"
          rows={criteria}
          rowKey={(criterion) => criterion.id}
          columns={[
            {
              key: "id",
              header: "Id",
              machine: true,
              cell: (criterion) => <span className="mono">{criterion.id}</span>,
            },
            { key: "kind", header: "Kind", cell: (criterion) => criterion.kind },
            { key: "claim", header: "Claim", cell: (criterion) => criterion.claim },
            {
              key: "command",
              header: "Command",
              machine: true,
              cell: (criterion) =>
                criterion.kind === "command" ? (
                  <span className={styles.wrap}>
                    {`${criterion.command} exits ${String(criterion.expectExit)}`}
                  </span>
                ) : (
                  "none"
                ),
            },
            {
              key: "lamp",
              header: "Proof",
              width: "3rem",
              cell: (criterion) => (
                <Lamp
                  state={states.get(criterion.id) ?? "wait"}
                  label={criterion.id}
                  green={proven}
                />
              ),
            },
          ]}
        />
      )}
      {spec.markdown === null ? (
        <p className={styles.quiet}>
          {onSave === undefined
            ? "This task has no spec."
            : "This task has no spec yet. Choose Write spec to write one."}
        </p>
      ) : (
        <Markdown source={spec.markdown} />
      )}
    </div>
  );
}
