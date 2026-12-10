import {
  checkSettingValue,
  type PluginSetting,
  type PluginSettingState,
  type PluginSettingValue,
} from "@fctry/core";
import { useState, type SyntheticEvent } from "react";
import { Field, Input, Select, TextButton } from "../../components/index.ts";
import { ActionError, Checkbox, errorMessage } from "../settings/AdminLayout.tsx";
import styles from "./PluginDetailPage.module.css";

/** Saves changed settings: `plugin.configure`. A rejection lists `key: reason` lines. */
export type SaveSettings = (values: Record<string, PluginSettingValue>) => void | Promise<void>;

/**
 * An edit of one field: text as typed, a checkbox state, or for a secret `null` to clear it.
 * Fields without an edit show the server's value, so a value changed elsewhere shows at once.
 */
type Edit = string | boolean | null;

/** The value a field shows for a setting: its edit, else the server's (stored or default). */
function shownText(setting: PluginSetting, state: PluginSettingState | undefined): string {
  const value = state?.value ?? ("default" in setting ? setting.default : undefined) ?? null;
  return value === null ? "" : String(value);
}

/** An edit as the value `plugin.configure` takes; a number field's text becomes a number. */
function editValue(setting: PluginSetting, edit: Edit): unknown {
  if (typeof edit !== "string" || setting.type !== "number") return edit;
  const text = edit.trim();
  return text === "" ? null : Number(text);
}

/**
 * The daemon's `key: reason` lines per key, and the lines that name no field. A line names a
 * field when it starts with the key of a setting of the form.
 */
export function fieldProblems(
  message: string,
  keys: readonly string[],
): { byKey: Record<string, string>; rest: string[] } {
  const byKey: Record<string, string> = {};
  const rest: string[] = [];
  for (const line of message.split("\n")) {
    const key = keys.find((candidate) => line.startsWith(`${candidate}: `));
    if (key === undefined) rest.push(line);
    else byKey[key] = line.slice(key.length + 2);
  }
  return { byKey, rest };
}

/**
 * A form rendered from a plugin's declared settings: text, number, a switch, a choice, or a
 * secret, which only says whether it is set and takes a new value to replace it. Only the
 * changed fields are sent; each is checked as the daemon checks it before sending.
 */
export function PluginSettingsForm({
  label,
  settings,
  values,
  onSave,
}: {
  /** Names the form for assistive technology. */
  label: string;
  settings: readonly PluginSetting[];
  /** The server's state per key; a missing key has no stored value. */
  values: Readonly<Record<string, PluginSettingState>>;
  onSave: SaveSettings;
}) {
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const keys = settings.map((setting) => setting.key);
  const dirty = Object.keys(edits).length > 0;

  function edit(key: string, next: Edit) {
    setEdits({ ...edits, [key]: next });
    setStatus("");
  }

  function save(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const changed: Record<string, PluginSettingValue> = {};
    const found: Record<string, string> = {};
    for (const setting of settings) {
      if (!(setting.key in edits)) continue;
      const edited = edits[setting.key] ?? null;
      // An empty replace field leaves a secret as it is.
      if (setting.type === "secret" && edited === "") continue;
      const checked = checkSettingValue(setting, editValue(setting, edited));
      if (checked.ok) changed[setting.key] = checked.value;
      else found[setting.key] = checked.message.slice(setting.key.length + 2);
    }
    setProblems(found);
    setFailure(null);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    Promise.resolve(onSave(changed))
      .then(() => {
        setEdits({});
        setStatus("Settings saved.");
      })
      .catch((reason: unknown) => {
        const { byKey, rest } = fieldProblems(errorMessage(reason), keys);
        setProblems(byKey);
        setFailure(rest.length === 0 ? null : rest.join("\n"));
      })
      .finally(() => {
        setBusy(false);
      });
  }

  return (
    <form className={styles.settingsForm} aria-label={label} noValidate onSubmit={save}>
      {settings.map((setting) => {
        const state = values[setting.key];
        const edited = edits[setting.key];
        const problem = problems[setting.key];
        const error = problem === undefined ? {} : { error: problem };
        const text = typeof edited === "string" ? edited : shownText(setting, state);
        switch (setting.type) {
          case "boolean":
            return (
              <div key={setting.key} className={styles.setting}>
                <Checkbox
                  label={setting.label}
                  {...(setting.help === undefined ? {} : { hint: setting.help })}
                  checked={typeof edited === "boolean" ? edited : text === "true"}
                  onChange={(event) => {
                    edit(setting.key, event.currentTarget.checked);
                  }}
                />
                <ActionError message={problem} />
              </div>
            );
          case "select":
            return (
              <Field key={setting.key} label={setting.label} hint={setting.help} {...error}>
                {(control) => (
                  <Select
                    {...control}
                    value={text}
                    onChange={(event) => {
                      edit(setting.key, event.currentTarget.value);
                    }}
                  >
                    {text === "" ? <option value="">Not set</option> : null}
                    {setting.options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            );
          case "secret": {
            const cleared = edited === null;
            const stored = state?.set === true && !cleared;
            return (
              <div key={setting.key} className={styles.setting}>
                <Field
                  label={setting.label}
                  hint={
                    <>
                      {stored ? "Set. " : cleared ? "Cleared when you save. " : "Not set. "}
                      {stored ? "Type a new value to replace it." : "Type a value to set it."}
                      {setting.help === undefined ? null : <> {setting.help}</>}
                    </>
                  }
                  {...error}
                >
                  {(control) => (
                    <Input
                      {...control}
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      value={typeof edited === "string" ? edited : ""}
                      onChange={(event) => {
                        edit(setting.key, event.currentTarget.value);
                      }}
                    />
                  )}
                </Field>
                {stored ? (
                  <TextButton
                    aria-label={`Clear ${setting.label}`}
                    onClick={() => {
                      edit(setting.key, null);
                    }}
                  >
                    Clear
                  </TextButton>
                ) : null}
              </div>
            );
          }
          case "number":
          case "string":
            return (
              <Field key={setting.key} label={setting.label} hint={setting.help} {...error}>
                {(control) => (
                  <Input
                    {...control}
                    {...(setting.type === "number"
                      ? { type: "number", inputMode: "decimal" as const }
                      : {})}
                    autoComplete="off"
                    value={text}
                    onChange={(event) => {
                      edit(setting.key, event.currentTarget.value);
                    }}
                  />
                )}
              </Field>
            );
        }
      })}
      <ActionError message={failure} />
      <div className={styles.saveRow}>
        <TextButton type="submit" disabled={busy || !dirty}>
          Save settings
        </TextButton>
        {dirty ? (
          <TextButton
            disabled={busy}
            onClick={() => {
              setEdits({});
              setProblems({});
              setFailure(null);
            }}
          >
            Discard changes
          </TextButton>
        ) : null}
        <span className="t-meta" role="status">
          {dirty ? "Unsaved changes." : status}
        </span>
      </div>
    </form>
  );
}
