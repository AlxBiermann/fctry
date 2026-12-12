import {
  criteriaSection,
  freezeHash,
  type ProofCriterion,
  type ProofList,
  type SpecView,
} from "@fctry/core";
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
import { RpcError } from "../../lib/rpc.ts";
import { ActionError, errorMessage } from "../settings/AdminLayout.tsx";
import { dateTime } from "./format.ts";
import { criterionStatuses } from "./proofs.ts";
import styles from "./SpecTab.module.css";

/**
 * Saves the edited Markdown against the spec it was loaded from (`baseHash`); `criteriaChanged` is
 * the reason when frozen criteria change. A rejection keeps the editor open with the reason.
 */
export type SaveSpec = (
  markdown: string,
  criteriaChanged: string | null,
  baseHash: string | null,
) => Promise<void> | void;

export interface SpecTabProps {
  spec: SpecView | undefined;
  proofs: ProofList | undefined;
  onSave?: SaveSpec | undefined;
  /** The editor is open; the page opens it for `Write spec` too. */
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
}

/** The daemon's refusal of a changed Proof criteria section without a reason. */
const FROZEN_REFUSAL = "Proof criteria are frozen";
const REASON_NEEDED = "The proof criteria are frozen. Say why they change, then save again.";

/** The daemon's error behind a rejected save, when it answered with one. */
function rpcErrorOf(error: unknown): RpcError | null {
  if (error instanceof RpcError) return error;
  return error instanceof Error && error.cause instanceof RpcError ? error.cause : null;
}

function SpecEditor({
  spec,
  onSave,
  onClose,
}: {
  spec: SpecView;
  onSave: SaveSpec;
  onClose: () => void;
}) {
  const [markdown, setMarkdown] = useState(spec.markdown ?? "");
  const [base, setBase] = useState(spec.hash);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  /** The human's text from before they loaded the newer spec, kept to copy from. */
  const [mine, setMine] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (saving) return;
    const why = reason.trim();
    if (
      spec.frozenHash !== null &&
      why === "" &&
      freezeHash(criteriaSection(markdown) ?? "") !== spec.frozenHash
    ) {
      setReasonError(REASON_NEEDED);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(markdown, why === "" ? null : why, base);
      onClose();
    } catch (failure) {
      const rpcError = rpcErrorOf(failure);
      if (rpcError?.code === "conflict" && rpcError.message === FROZEN_REFUSAL) {
        setReasonError(REASON_NEEDED);
      } else if (rpcError?.code === "conflict") {
        setConflict(true);
      } else {
        setError(errorMessage(failure));
      }
      setSaving(false);
    }
  }

  function loadNewer() {
    setMine(markdown);
    setMarkdown(spec.markdown ?? "");
    setBase(spec.hash);
    setConflict(false);
  }

  return (
    <form className={styles.editor} onSubmit={(event) => void submit(event)}>
      {conflict ? (
        <div className={styles.problems} role="alert">
          <p className={styles.problemsTitle}>The spec changed while you edited it.</p>
          <p>
            Load the new version and apply your edit to it again. Your text stays below to copy
            from.
          </p>
          <div className={styles.buttons}>
            <TextButton disabled={saving || spec.hash === base} onClick={loadNewer}>
              Load the new version
            </TextButton>
          </div>
        </div>
      ) : null}
      <Field
        label="Spec"
        hint="Sections in order: Goal, Scope, Proof criteria; then Decisions and Glossary if needed."
      >
        {(control) => (
          <Textarea
            {...control}
            machine
            rows={22}
            autoFocus
            readOnly={saving}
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
          {...(reasonError === null ? {} : { error: reasonError })}
        >
          {(control) => (
            <Input
              {...control}
              readOnly={saving}
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
                setReasonError(null);
              }}
            />
          )}
        </Field>
      )}
      <ActionError message={error} />
      <div className={styles.buttons}>
        <TextButton type="submit" disabled={saving}>
          Save spec
        </TextButton>
        <TextButton disabled={saving} onClick={onClose}>
          Discard changes
        </TextButton>
      </div>
      {mine === null ? null : (
        <Field label="Your edit" hint="What you wrote before you loaded the new version.">
          {(control) => <Textarea {...control} machine readOnly rows={12} value={mine} />}
        </Field>
      )}
    </form>
  );
}

/**
 * The Markdown around its `## Proof criteria` section, which the criteria table stands in for;
 * null when the spec has no such section.
 */
export function splitAtCriteria(markdown: string): { before: string; after: string } | null {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => /^##\s+Proof criteria\s*$/.test(line));
  if (start === -1) return null;
  const next = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  return {
    before: lines.slice(0, start).join("\n"),
    after: next === -1 ? "" : lines.slice(next).join("\n"),
  };
}

/** The spec rendered, its criteria with lamps, its freeze state, and an editor for a human. */
export function SpecTab({ spec, proofs, onSave, editing, onEditingChange }: SpecTabProps) {
  if (spec === undefined) return <p className={styles.quiet}>Loading the spec.</p>;
  if (editing && onSave !== undefined) {
    return (
      <SpecEditor
        spec={spec}
        onSave={onSave}
        onClose={() => {
          onEditingChange(false);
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
  const table =
    criteria.length === 0 ? null : (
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
    );
  // The table stands where the spec's own Proof criteria section is, so they show once.
  const parts = spec.markdown === null || table === null ? null : splitAtCriteria(spec.markdown);
  return (
    <div className={styles.spec}>
      <div className={styles.bar}>
        <p className={styles.quiet}>
          {spec.frozenAt === null ? "Not frozen" : `Frozen ${dateTime(spec.frozenAt)}`}
        </p>
        {onSave === undefined ? null : (
          <TextButton
            onClick={() => {
              onEditingChange(true);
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
      {spec.markdown === null ? (
        <>
          {table}
          <p className={styles.quiet}>
            {onSave === undefined
              ? "This task has no spec."
              : "This task has no spec yet. Choose Write spec to write one."}
          </p>
        </>
      ) : parts === null ? (
        <>
          {table}
          <Markdown source={spec.markdown} />
        </>
      ) : (
        <>
          {parts.before.trim() === "" ? null : <Markdown source={parts.before} />}
          {table}
          {parts.after.trim() === "" ? null : <Markdown source={parts.after} />}
        </>
      )}
    </div>
  );
}
