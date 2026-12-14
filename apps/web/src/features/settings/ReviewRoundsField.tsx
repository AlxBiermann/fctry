import { useState } from "react";
import { Field, Input, TextButton } from "../../components/index.ts";
import { ActionError, errorMessage } from "./AdminLayout.tsx";
import styles from "./SettingsPage.module.css";

/** Key by the saved limit. An empty project field follows the global setting. */
export function ReviewRoundsField({
  value,
  onSave,
  project,
}: {
  value: number | undefined;
  onSave: (rounds: number) => void | Promise<void>;
  project?: { defaultRounds: number; onReset: () => void | Promise<void> };
}) {
  const [draft, setDraft] = useState(value === undefined ? "" : String(value));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const rounds = Number(draft);
  const valid = Number.isSafeInteger(rounds) && rounds >= 1;
  const inherited = project !== undefined && value === undefined;

  async function save(change: () => void | Promise<void>) {
    setBusy(true);
    setFailure(null);
    try {
      await change();
    } catch (reason) {
      setFailure(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className={styles.reviewRounds}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && rounds !== value && !busy) void save(() => onSave(rounds));
      }}
    >
      <Field
        label="Maximum review rounds"
        hint={
          inherited
            ? `Using the global default (${String(project.defaultRounds)}). Enter a number to override it.`
            : "Includes the first review. Set 1 to ask for help as soon as changes are requested."
        }
        {...(!valid && !(inherited && draft === "")
          ? { error: "Enter a whole number of at least 1." }
          : {})}
      >
        {(control) => (
          <Input
            {...control}
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            disabled={busy}
            placeholder={inherited ? String(project.defaultRounds) : undefined}
            value={draft}
            onChange={(event) => {
              setDraft(event.currentTarget.value);
            }}
          />
        )}
      </Field>
      <div className={styles.saveRow}>
        <TextButton type="submit" disabled={busy || !valid || rounds === value}>
          Save review rounds
        </TextButton>
        {project !== undefined && !inherited ? (
          <TextButton type="button" disabled={busy} onClick={() => void save(project.onReset)}>
            Use global default ({project.defaultRounds})
          </TextButton>
        ) : null}
      </div>
      <ActionError message={failure} />
    </form>
  );
}
