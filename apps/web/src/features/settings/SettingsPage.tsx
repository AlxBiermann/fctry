import {
  DEFAULT_LAUNCHERS,
  THEMES,
  launcherSchema,
  type Launcher,
  type SettingsView,
  type Theme,
} from "@fctry/core";
import { useId, useState } from "react";
import { Field, Input, Kv, TextButton } from "../../components/index.ts";
import {
  ActionError,
  AdminPage,
  AdminSection,
  Checkbox,
  CopyBlock,
  errorMessage,
  type CopyText,
} from "./AdminLayout.tsx";
import styles from "./SettingsPage.module.css";

export const HERDR_MISSING = "herdr was not found on PATH";

const THEME_LABELS: Readonly<Record<Theme, string>> = { paper: "Paper", ink: "Ink" };

/** The placeholders a launcher prompt may use. */
const PROMPT_PLACEHOLDERS = [
  "{task.id}",
  "{task.title}",
  "{task.branch}",
  "{task.worktree}",
  "{project.id}",
  "{project.repoPath}",
  "{pr.number}",
  "{pr.url}",
] as const;

/** `fctry mcp config`, HTTP part: what an agent adds to reach the running daemon. */
export function httpMcpConfig(port: number): string {
  return `${JSON.stringify(
    { mcpServers: { fctry: { type: "http", url: `http://127.0.0.1:${String(port)}/mcp` } } },
    null,
    2,
  )}\n`;
}

export const STDIO_MCP_CONFIG = `${JSON.stringify(
  { mcpServers: { fctry: { command: "fctry", args: ["mcp"] } } },
  null,
  2,
)}\n`;

export interface SettingsPageProps {
  settings: SettingsView;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  /** Runs `settings.set` with `herdr.enabled`. A rejection shows its message. */
  onHerdrChange: (enabled: boolean) => void | Promise<void>;
  /** Runs `settings.set` with `launchers`. A rejection shows its message. */
  onLaunchersChange: (launchers: Launcher[]) => void | Promise<void>;
  copy?: CopyText;
}

/** Settings: theme, port, herdr, launchers, skill install commands and MCP config snippets. */
export function SettingsPage({
  settings,
  theme,
  onThemeChange,
  onHerdrChange,
  onLaunchersChange,
  copy,
}: SettingsPageProps) {
  const { config, herdr } = settings;
  const copyProp = copy === undefined ? {} : { copy };
  const themeName = useId();

  return (
    <AdminPage title="Settings" summary={`fctry ${settings.version}`}>
      <AdminSection title="Theme">
        <fieldset className={styles.themes}>
          <legend className="visually-hidden">Theme</legend>
          {THEMES.map((option) => (
            <label key={option} className={styles.themeOption}>
              <input
                type="radio"
                name={themeName}
                value={option}
                checked={theme === option}
                className={styles.radio}
                onChange={() => {
                  onThemeChange(option);
                }}
              />
              {THEME_LABELS[option]}
            </label>
          ))}
        </fieldset>
      </AdminSection>

      <AdminSection
        title="Daemon"
        note={
          <>
            The port is read-only here. Run <code>fctry up --port &lt;n&gt;</code> to change it.
          </>
        }
      >
        <div className={styles.facts}>
          <Kv
            items={[
              { key: "port", value: String(config.port), machine: true },
              { key: "address", value: `http://127.0.0.1:${String(config.port)}`, machine: true },
              { key: "home", value: settings.home, machine: true },
              { key: "skills", value: settings.skillsRoot, machine: true },
              { key: "version", value: settings.version, machine: true },
            ]}
          />
        </div>
      </AdminSection>

      <AdminSection
        title="herdr"
        note="herdr runs agents in terminal workspaces. With it, tasks get Launch agent and Focus in herdr."
      >
        <HerdrToggle
          available={herdr.available}
          version={herdr.version}
          enabled={config.herdr.enabled}
          onChange={onHerdrChange}
        />
      </AdminSection>

      <LaunchersEditor launchers={config.launchers} onSave={onLaunchersChange} />

      <AdminSection
        title="Skills"
        note="Install the six entry skills, start, pause, continue, plugins, projects and intake, into an agent."
      >
        <div className={styles.blocks}>
          <CopyBlock
            label="Claude Code"
            note="Writes a Claude Code plugin; the skills then run as /fctry:start and so on."
            caption="shell"
            text="fctry skills install --harness claude"
            {...copyProp}
          />
          <CopyBlock
            label="Other agents"
            note="Copies the skills to ~/.agents/skills as fctry-start and so on."
            caption="shell"
            text="fctry skills install --harness agents"
            {...copyProp}
          />
        </div>
      </AdminSection>

      <AdminSection
        title="MCP"
        note={
          <>
            Add one of these to an agent's MCP config. <code>fctry mcp config</code> prints both.
          </>
        }
      >
        <div className={styles.blocks}>
          <CopyBlock
            label="HTTP"
            note="The daemon must be running."
            caption=".mcp.json"
            text={httpMcpConfig(config.port)}
            {...copyProp}
          />
          <CopyBlock
            label="stdio"
            note="Starts the daemon when it is not running."
            caption=".mcp.json"
            text={STDIO_MCP_CONFIG}
            {...copyProp}
          />
        </div>
      </AdminSection>
    </AdminPage>
  );
}

export interface HerdrToggleProps {
  /** `herdr --version` succeeded. */
  available: boolean;
  version: string | null;
  enabled: boolean;
  onChange: (enabled: boolean) => void | Promise<void>;
}

/** The herdr switch; disabled with `herdr was not found on PATH` when herdr is missing. */
export function HerdrToggle({ available, version, enabled, onChange }: HerdrToggleProps) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // `herdr --version` prints `herdr 0.9.3`; a bare number still gets the name.
  const named =
    version === null ? "herdr" : version.startsWith("herdr") ? version : `herdr ${version}`;
  const found = `${named} is on PATH.`;
  const status = available
    ? `${found} ${enabled ? "Launch controls are shown on tasks." : "Tasks show a copy field with the launcher prompt instead."}`
    : HERDR_MISSING;

  return (
    <div className={styles.herdr}>
      <Checkbox
        switchRole
        label="Use herdr to launch agents"
        hint={status}
        checked={available && enabled}
        disabled={!available || busy}
        onChange={(event) => {
          const next = event.currentTarget.checked;
          setBusy(true);
          setFailure(null);
          Promise.resolve(onChange(next))
            .catch((reason: unknown) => {
              setFailure(errorMessage(reason));
            })
            .finally(() => {
              setBusy(false);
            });
        }}
      />
      <ActionError message={failure} />
    </div>
  );
}

interface Draft {
  key: number;
  id: string;
  title: string;
  harness: string;
  prompt: string;
}

function toDrafts(launchers: readonly Launcher[], start: number): Draft[] {
  return launchers.map((launcher, index) => ({
    key: start + index,
    id: launcher.id,
    title: launcher.title,
    harness: launcher.harness ?? "",
    prompt: launcher.prompt,
  }));
}

/** Drafts as launchers, or the problems that stop saving them (one sentence each). */
export function parseLaunchers(
  drafts: readonly Omit<Draft, "key">[],
): { launchers: Launcher[] } | { problems: string[] } {
  const problems: string[] = [];
  const launchers: Launcher[] = [];
  const seen = new Set<string>();
  drafts.forEach((draft, index) => {
    const candidate: Record<string, string> = {
      id: draft.id.trim(),
      title: draft.title.trim(),
      prompt: draft.prompt.trim(),
    };
    if (draft.harness.trim() !== "") candidate.harness = draft.harness.trim();
    const parsed = launcherSchema.safeParse(candidate);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        problems.push(`Launcher ${String(index + 1)}, ${issue.path.join(".")}: ${issue.message}`);
      }
      return;
    }
    if (seen.has(parsed.data.id)) {
      problems.push(`Launcher ${String(index + 1)}, id: ${parsed.data.id} is used twice`);
      return;
    }
    seen.add(parsed.data.id);
    launchers.push(parsed.data);
  });
  return problems.length === 0 ? { launchers } : { problems };
}

function LaunchersEditor({
  launchers,
  onSave,
}: {
  launchers: readonly Launcher[];
  onSave: (launchers: Launcher[]) => void | Promise<void>;
}) {
  const [drafts, setDrafts] = useState(() => toDrafts(launchers, 0));
  const [nextKey, setNextKey] = useState(launchers.length);
  const [problems, setProblems] = useState<string[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);

  function update(key: number, patch: Partial<Omit<Draft, "key">>) {
    setSaved("");
    setDrafts(drafts.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)));
  }

  function save() {
    const result = parseLaunchers(drafts);
    if ("problems" in result) {
      setProblems(result.problems);
      return;
    }
    setProblems([]);
    setFailure(null);
    setBusy(true);
    Promise.resolve(onSave(result.launchers))
      .then(() => {
        setSaved("Launchers saved.");
      })
      .catch((reason: unknown) => {
        setFailure(errorMessage(reason));
      })
      .finally(() => {
        setBusy(false);
      });
  }

  return (
    <AdminSection
      title="Launchers"
      note={
        <>
          Prompts sent to an agent launched in herdr. Placeholders:{" "}
          <code>{PROMPT_PLACEHOLDERS.join(" ")}</code>.
        </>
      }
      actions={
        <>
          <TextButton
            onClick={() => {
              setSaved("");
              setDrafts([...drafts, { key: nextKey, id: "", title: "", harness: "", prompt: "" }]);
              setNextKey(nextKey + 1);
            }}
          >
            Add launcher
          </TextButton>
          <TextButton
            onClick={() => {
              setSaved("");
              setDrafts(toDrafts(DEFAULT_LAUNCHERS, nextKey));
              setNextKey(nextKey + DEFAULT_LAUNCHERS.length);
            }}
          >
            Restore defaults
          </TextButton>
        </>
      }
    >
      {drafts.length === 0 ? (
        <p className={styles.empty}>
          No launcher. Tasks can still be started by hand with /fctry:start.
        </p>
      ) : (
        <ul role="list" className={styles.launchers}>
          {drafts.map((draft, index) => (
            <li key={draft.key} className={styles.launcher}>
              <fieldset className={styles.launcherFields}>
                <legend className={styles.launcherLegend}>
                  {draft.title.trim() === "" ? `Launcher ${String(index + 1)}` : draft.title}
                </legend>
                <div className={styles.launcherGrid}>
                  <Field label="Id">
                    {(control) => (
                      <Input
                        {...control}
                        machine
                        spellCheck={false}
                        autoComplete="off"
                        value={draft.id}
                        onChange={(event) => {
                          update(draft.key, { id: event.currentTarget.value });
                        }}
                      />
                    )}
                  </Field>
                  <Field label="Title">
                    {(control) => (
                      <Input
                        {...control}
                        autoComplete="off"
                        value={draft.title}
                        onChange={(event) => {
                          update(draft.key, { title: event.currentTarget.value });
                        }}
                      />
                    )}
                  </Field>
                  <Field label="Harness" hint="Empty uses the project's.">
                    {(control) => (
                      <Input
                        {...control}
                        autoComplete="off"
                        value={draft.harness}
                        onChange={(event) => {
                          update(draft.key, { harness: event.currentTarget.value });
                        }}
                      />
                    )}
                  </Field>
                  <Field label="Prompt">
                    {(control) => (
                      <Input
                        {...control}
                        machine
                        spellCheck={false}
                        autoComplete="off"
                        value={draft.prompt}
                        onChange={(event) => {
                          update(draft.key, { prompt: event.currentTarget.value });
                        }}
                      />
                    )}
                  </Field>
                </div>
              </fieldset>
              <TextButton
                className={styles.remove}
                aria-label={`Remove launcher ${draft.title.trim() === "" ? String(index + 1) : draft.title}`}
                onClick={() => {
                  setSaved("");
                  setDrafts(drafts.filter((other) => other.key !== draft.key));
                }}
              >
                Remove
              </TextButton>
            </li>
          ))}
        </ul>
      )}
      {problems.length === 0 ? null : (
        <ul role="alert" className={styles.problems}>
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      <ActionError message={failure} />
      <div className={styles.saveRow}>
        <TextButton disabled={busy} onClick={save}>
          Save launchers
        </TextButton>
        <span className="t-meta" role="status">
          {saved}
        </span>
      </div>
    </AdminSection>
  );
}
