import { parseSpec, type ProofCriterion } from "@fctry/core";
import { Field, Input, Select, TextButton, Textarea } from "../components/index.ts";
import styles from "./SpecInput.module.css";

interface Check {
  id: string;
  kind: ProofCriterion["kind"] | "";
  claim: string;
  command: string;
}

interface Fields {
  goal: string;
  scope: string;
  checks: Check[];
}

export type SpecDraft = string | Fields;

function emptyCheck(n: number): Check {
  return { id: `P${String(n)}`, kind: "", claim: "", command: "" };
}

function checkLine(check: Check) {
  const { id, kind } = check;
  const claim = check.claim.trim();
  const command = check.command.trim();
  if (kind === "video" || kind === "screenshot") return `- **${id}** (${kind}) ${claim}`;
  if (kind === "command" && claim && !claim.includes("`") && command && !command.includes("`"))
    return `- **${id}** ${claim}: \`${command}\` exits 0`;
  // A work in progress stays editable. A pasted command in the claim alone must never pass the gate.
  return `- [Draft ${id}] ${claim}${kind === "command" ? " — " + command : ""}`;
}

export function specText(draft: SpecDraft): string {
  if (typeof draft === "string") return draft;
  const goal = draft.goal.trim();
  const scope = draft.scope.trim();
  if (!goal && !scope && draft.checks.every((c) => !c.claim.trim() && !c.command.trim())) return "";
  return `## Goal\n${goal}\n\n## Scope\n${scope}\n\n## Proof criteria\n${draft.checks.map(checkLine).join("\n")}\n`;
}

/** Offer the reverse conversion only when it preserves every byte, including proof IDs.
 * Handwritten sections, output matchers and formatting always stay in the Markdown editor. */
function asFields(text: string): Fields | null {
  if (text === "") return { goal: "", scope: "", checks: [emptyCheck(1)] };
  const parsed = parseSpec(text);
  if (!parsed.ok) return null;
  const { goal, scope, criteria } = parsed.spec;
  if (goal.includes("\n") || scope.includes("\n")) return null;
  const checks = criteria.map((criterion) => ({
    id: criterion.id,
    kind: criterion.kind,
    claim: criterion.claim,
    command: criterion.kind === "command" ? criterion.command : "",
  }));
  const draft = { goal, scope, checks };
  return specText(draft) === text ? draft : null;
}

export function specHint(draft: SpecDraft, fallback: string) {
  if (typeof draft === "string") return fallback;
  if (!draft.goal.trim()) return "Describe the goal.";
  for (const check of draft.checks) {
    if (!check.kind) return `Choose the evidence for ${check.id}.`;
    if (!check.claim.trim()) return `Describe what ${check.id} should prove.`;
    if (check.kind === "command" && !check.command.trim())
      return `Enter the command for ${check.id}.`;
    if (check.kind === "command" && (check.command.includes("`") || check.claim.includes("`")))
      return `Remove backticks from ${check.id}. The spec adds them around the command.`;
  }
  return fallback;
}

export function SpecInput({
  draft,
  onChange,
  disabled = false,
  editor = false,
  frozen = false,
}: {
  draft: SpecDraft;
  onChange: (draft: SpecDraft) => void;
  disabled?: boolean;
  editor?: boolean;
  frozen?: boolean;
}) {
  if (typeof draft === "string") {
    const fields = frozen ? null : asFields(draft);
    return (
      <div className={styles.markdown}>
        {fields ? (
          <TextButton
            disabled={disabled}
            onClick={() => {
              onChange(fields);
            }}
          >
            Write with fields
          </TextButton>
        ) : null}
        <Field
          label="Spec"
          hint="Use ## Goal, ## Scope and ## Proof criteria. The gate runs proof commands, so include only ones you trust."
        >
          {(control) => (
            <Textarea
              {...control}
              machine
              rows={editor ? 22 : 6}
              autoFocus={editor}
              placeholder={
                "## Goal\nWhat should change?\n## Scope\nWhich files can change?\n## Proof criteria\n- **P1** (screenshot) The retry button is visible."
              }
              value={draft}
              readOnly={disabled}
              onChange={(event) => {
                onChange(event.currentTarget.value);
              }}
            />
          )}
        </Field>
      </div>
    );
  }
  const update = (check: Check, patch: Partial<Check>) => {
    onChange({
      ...draft,
      checks: draft.checks.map((row) => (row === check ? { ...row, ...patch } : row)),
    });
  };
  const markdown = specText(draft);
  const parsed = parseSpec(markdown);
  return (
    <fieldset className={styles.fields} disabled={disabled}>
      <legend>Spec</legend>
      <TextButton
        className={styles.switch}
        onClick={() => {
          onChange(markdown);
        }}
      >
        Edit Markdown
      </TextButton>
      <Field label="Goal">
        {(control) => (
          <Input
            {...control}
            autoFocus
            value={draft.goal}
            placeholder="What should change?"
            onChange={(event) => {
              onChange({ ...draft, goal: event.currentTarget.value });
            }}
          />
        )}
      </Field>
      <Field
        label="Scope"
        hint="Name the parts of the project that may change. Wrap file patterns in backticks."
      >
        {(control) => (
          <Input
            {...control}
            value={draft.scope}
            placeholder="For example, the sign-in form"
            onChange={(event) => {
              onChange({ ...draft, scope: event.currentTarget.value });
            }}
          />
        )}
      </Field>
      {draft.checks.map((check) => (
        <div key={check.id} className={styles.check}>
          <div className={styles.row}>
            <Field label={`Evidence for ${check.id}`}>
              {(control) => (
                <Select
                  {...control}
                  value={check.kind}
                  onChange={(event) => {
                    const kind = event.currentTarget.value;
                    if (
                      kind === "" ||
                      kind === "screenshot" ||
                      kind === "video" ||
                      kind === "command"
                    )
                      update(check, { kind });
                  }}
                >
                  <option value="">Choose evidence</option>
                  <option value="screenshot">Screenshot</option>
                  <option value="video">Video</option>
                  <option value="command">Run a command</option>
                </Select>
              )}
            </Field>
            <Field label={`Expected result for ${check.id}`}>
              {(control) => (
                <Input
                  {...control}
                  value={check.claim}
                  placeholder="What will prove it works?"
                  onChange={(event) => {
                    update(check, { claim: event.currentTarget.value });
                  }}
                />
              )}
            </Field>
          </div>
          {check.kind === "command" ? (
            <Field
              label={`Command for ${check.id}`}
              hint="The gate runs this command and expects exit code 0. Only use commands you trust."
            >
              {(control) => (
                <Input
                  {...control}
                  machine
                  value={check.command}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => {
                    update(check, { command: event.currentTarget.value });
                  }}
                />
              )}
            </Field>
          ) : null}
          {draft.checks.length > 1 ? (
            <TextButton
              onClick={() => {
                onChange({ ...draft, checks: draft.checks.filter((row) => row !== check) });
              }}
            >
              Remove {check.id}
            </TextButton>
          ) : null}
        </div>
      ))}
      <TextButton
        onClick={() => {
          let next = 1;
          const ids = new Set(draft.checks.map((check) => check.id));
          while (ids.has("P" + String(next))) next++;
          onChange({ ...draft, checks: [...draft.checks, emptyCheck(next)] });
        }}
      >
        Add proof criterion
      </TextButton>
      {editor ? (
        <p role="status" className="t-meta">
          {parsed.ok
            ? "The spec format is valid."
            : specHint(draft, parsed.problems[0] ?? "Check the spec.")}
        </p>
      ) : null}
    </fieldset>
  );
}
