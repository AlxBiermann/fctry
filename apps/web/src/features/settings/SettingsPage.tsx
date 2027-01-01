import {
  DEFAULT_LAUNCHERS,
  HERDR_CLIENTS,
  launcherSchema,
  type HerdrClientId,
  type Launcher,
  type ReleaseStatus,
  type SettingsView,
} from "@fctry/core";
import { useId, useState, type ReactNode } from "react";
import { ActionMenu, Field, Input, Kv, Select, TextButton } from "../../components/index.ts";
import { AppLink } from "../cards/link.tsx";
import {
  ActionError,
  AdminPage,
  AdminSection,
  Checkbox,
  CopyBlock,
  errorMessage,
  type CopyText,
} from "./AdminLayout.tsx";
import { formatMoment } from "../stats/format.ts";
import { ReviewRoundsField } from "./ReviewRoundsField.tsx";
import styles from "./SettingsPage.module.css";

export const HERDR_MISSING = "herdr was not found on PATH";
export const HERDR_APP_MISSING = "herdr-app or hc was not found on PATH";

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
  onReviewRoundsChange: (rounds: number) => void | Promise<void>;
  /** Runs `settings.set` with `herdr.enabled`. A rejection shows its message. */
  onHerdrChange: (enabled: boolean) => void | Promise<void>;
  /** Runs `settings.set` with `herdr.client`. A rejection shows its message. */
  onHerdrClientChange: (client: HerdrClientId) => void | Promise<void>;
  /** Runs `settings.set` with `launchers`. A rejection shows its message. */
  onLaunchersChange: (launchers: Launcher[]) => void | Promise<void>;
  /** `release.status`; null while it loads or when the daemon cannot answer. */
  release: ReleaseStatus | null;
  /** Runs `settings.set` with `updateCheck`. A rejection shows its message. */
  onUpdateCheckChange: (enabled: boolean) => void | Promise<void>;
  /** Runs `release.status` with `force`; resolves with the new status. A rejection shows its message. */
  onCheckNow: () => Promise<ReleaseStatus>;
  copy?: CopyText;
  /** Links to the other pages of Settings. */
  nav?: ReactNode;
}

/** Settings: port, herdr, launchers, skill install commands and MCP config snippets. */
export function SettingsPage({
  settings,
  onReviewRoundsChange,
  onHerdrChange,
  onHerdrClientChange,
  onLaunchersChange,
  release,
  onUpdateCheckChange,
  onCheckNow,
  copy,
  nav,
}: SettingsPageProps) {
  const { config } = settings;
  const clients = { herdr: settings.herdr, "herdr-app": settings.herdrApp };
  const client = clients[config.herdr.client];
  const copyProp = copy === undefined ? {} : { copy };
  return (
    <AdminPage title="Settings" summary={`fctry ${settings.version}`} nav={nav}>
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
        title="Update"
        note="fctry is updated from the command line: the package, the daemon and the entry skills of your harnesses in one step."
      >
        <div className={styles.herdr}>
          <Kv
            items={[
              { key: "installed", value: settings.version, machine: true },
              { key: "newest", value: release?.latest ?? "not checked", machine: true },
              {
                key: "checked",
                value: release?.checkedAt ? formatMoment(release.checkedAt) : "never",
              },
            ]}
          />
          {release?.checking === true ? (
            <CheckNow checkedAt={release.checkedAt} onCheck={onCheckNow} />
          ) : null}
          {release !== null && release.updateAvailable && release.latest !== null ? (
            <CopyBlock
              label={`Update to ${release.latest}`}
              note="Installs the new release, restarts the daemon and rewrites the entry skills. Reload this page afterwards."
              caption="shell"
              text="fctry update"
              {...copyProp}
            />
          ) : null}
          <UpdateCheckToggle enabled={config.updateCheck} onChange={onUpdateCheckChange} />
        </div>
      </AdminSection>

      <AdminSection
        title="Reviews"
        note="Build and Fix tasks wait for you if the last review still requests changes. Projects can override this limit."
      >
        <ReviewRoundsField
          key={config.reviewRounds}
          value={config.reviewRounds}
          onSave={onReviewRoundsChange}
        />
      </AdminSection>

      <div id="herdr" className={styles.terminal}>
        <AdminSection
          title="herdr"
          note={
            settings.herdrPlugin === false
              ? "The plugin is inactive. Your client and default are saved."
              : "Choose the terminal client. You can assign herdr to individual roles in Agent settings."
          }
        >
          {settings.herdrPlugin === false ? (
            <p className="t-card">
              <AppLink href="/plugins/herdr">Review herdr plugin</AppLink>
            </p>
          ) : (
            <div className={styles.herdr}>
              <HerdrClientField
                client={config.herdr.client}
                available={{
                  herdr: clients.herdr.available,
                  "herdr-app": clients["herdr-app"].available,
                }}
                onChange={onHerdrClientChange}
              />
              <HerdrToggle
                client={config.herdr.client}
                available={client.available}
                version={client.version}
                enabled={config.herdr.enabled}
                allowClear={settings.herdrPlugin === true}
                onChange={onHerdrChange}
              />
              <p className="t-card">
                <AppLink href="/settings/agents">Agent settings</AppLink>
              </p>
            </div>
          )}
        </AdminSection>
      </div>

      <LaunchersEditor launchers={config.launchers} onSave={onLaunchersChange} />

      <AdminSection
        title="Skills"
        note="Install the entry skills into an agent: start, pause, continue, plugins, projects, gate, intake, retro and the entry skill of each enabled plugin."
      >
        <div className={styles.blocks}>
          <CopyBlock
            label="Claude Code"
            note={
              <>
                Writes a Claude Code plugin; the skills then run as <code>/fctry:start</code> and so
                on.
              </>
            }
            caption="shell"
            text="fctry skills install --harness claude"
            {...copyProp}
          />
          <CopyBlock
            label="Other agents"
            note={
              <>
                Copies the skills to <code>~/.agents/skills</code> as <code>fctry-start</code> and
                so on.
              </>
            }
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

/** Follows a settings change: `busy` while it runs, `failure` with the message of a rejection. */
function useSaving() {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  function save(change: void | Promise<void>) {
    setBusy(true);
    setFailure(null);
    Promise.resolve(change)
      .catch((reason: unknown) => {
        setFailure(errorMessage(reason));
      })
      .finally(() => {
        setBusy(false);
      });
  }
  return { busy, failure, save };
}

const CLIENT_TITLES: Record<HerdrClientId, string> = {
  herdr: "herdr, the terminal multiplexer",
  "herdr-app": "herdr-app, the desktop app",
};

export interface HerdrClientFieldProps {
  client: HerdrClientId;
  /** Whether each client's binaries are on PATH; a missing client cannot be chosen. */
  available: Record<HerdrClientId, boolean>;
  onChange: (client: HerdrClientId) => void | Promise<void>;
}

/** Which herdr fctry drives: the `herdr` CLI, or herdr-app through its runtime `hc`. */
export function HerdrClientField({ client, available, onChange }: HerdrClientFieldProps) {
  const { busy, failure, save } = useSaving();
  return (
    <>
      <Field
        label="Client"
        hint="Agents started through one client do not show in the other. herdr-app needs hc, its runtime, on PATH."
      >
        {(control) => (
          <Select
            {...control}
            value={client}
            disabled={busy}
            onChange={(event) => {
              const next = HERDR_CLIENTS.find((id) => id === event.target.value);
              if (next !== undefined) save(onChange(next));
            }}
          >
            {HERDR_CLIENTS.map((id) => (
              <option key={id} value={id} disabled={!available[id] && id !== client}>
                {available[id] ? CLIENT_TITLES[id] : `${CLIENT_TITLES[id]} (not on PATH)`}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <ActionError message={failure} />
    </>
  );
}

export interface HerdrToggleProps {
  client: HerdrClientId;
  /** The client's `--version` succeeded. */
  available: boolean;
  version: string | null;
  enabled: boolean;
  /** A plugin default can be cleared even after the client was uninstalled. */
  allowClear?: boolean;
  onChange: (enabled: boolean) => void | Promise<void>;
}

/** Selecting a default needs an installed client. Clearing one only updates settings. */
export function HerdrToggle({
  client,
  available,
  version,
  enabled,
  allowClear,
  onChange,
}: HerdrToggleProps) {
  const { busy, failure, save } = useSaving();
  // `herdr --version` prints `herdr 0.9.3`; a bare number still gets the name.
  const named =
    version === null ? client : version.startsWith(client) ? version : `${client} ${version}`;
  const found = `${named} is on PATH.`;
  const canChange = available || (allowClear === true && enabled);
  const missing = client === "herdr" ? HERDR_MISSING : HERDR_APP_MISSING;
  const status = available
    ? `${found} ${enabled ? "Unassigned roles use this client." : "Unassigned roles show a prompt to copy."} Explicit role assignments still apply.`
    : canChange
      ? `${missing}. Turn this off to copy the prompt for unassigned roles.`
      : missing;

  return (
    <>
      <Checkbox
        switchRole
        label="Use herdr for unassigned roles"
        hint={status}
        checked={canChange && enabled}
        disabled={!canChange || busy}
        onChange={(event) => {
          save(onChange(event.currentTarget.checked));
        }}
      />
      <ActionError message={failure} />
    </>
  );
}

/**
 * `Check now`: asks the registry at once. The registry's silence is not an error of the daemon,
 * so it shows as a status: the check answered when `checkedAt` moved.
 */
function CheckNow({
  checkedAt,
  onCheck,
}: {
  checkedAt: string | null;
  onCheck: () => Promise<ReleaseStatus>;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <>
      <div className={styles.check}>
        <TextButton
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setStatus("");
            setFailure(null);
            onCheck()
              .then(
                (next) => {
                  setStatus(
                    next.checkedAt !== null && next.checkedAt !== checkedAt
                      ? "Checked just now."
                      : "The npm registry did not answer. Try again later.",
                  );
                },
                (reason: unknown) => {
                  setFailure(errorMessage(reason));
                },
              )
              .finally(() => {
                setBusy(false);
              });
          }}
        >
          {busy ? "Checking…" : "Check now"}
        </TextButton>
        <span className="t-meta" role="status">
          {status}
        </span>
      </div>
      <ActionError message={failure} />
    </>
  );
}

/** The switch of `config.updateCheck`. */
function UpdateCheckToggle({
  enabled,
  onChange,
}: {
  enabled: boolean;
  onChange: (enabled: boolean) => void | Promise<void>;
}) {
  const { busy, failure, save } = useSaving();
  return (
    <>
      <Checkbox
        switchRole
        label="Check for new releases"
        hint="At most once a day the daemon asks registry.npmjs.org for the newest fctry version. Nothing about you or your work is sent."
        checked={enabled}
        disabled={busy}
        onChange={(event) => {
          save(onChange(event.currentTarget.checked));
        }}
      />
      <ActionError message={failure} />
    </>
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

/** The drafts would save exactly these launchers. */
function matchesLaunchers(drafts: readonly Draft[], launchers: readonly Launcher[]): boolean {
  return (
    drafts.length === launchers.length &&
    drafts.every((draft, index) => {
      const launcher = launchers[index];
      return (
        draft.id.trim() === launcher?.id &&
        draft.title.trim() === launcher.title &&
        draft.harness.trim() === (launcher.harness ?? "") &&
        draft.prompt.trim() === launcher.prompt
      );
    })
  );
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
  // The server's launchers are the baseline. When they change (another tab, the CLI, an agent)
  // while nothing is edited, the drafts follow them; edited drafts stay and compare against them.
  const [seen, setSeen] = useState(launchers);
  if (seen !== launchers) {
    setSeen(launchers);
    if (matchesLaunchers(drafts, seen)) {
      setDrafts(toDrafts(launchers, nextKey));
      setNextKey(nextKey + launchers.length);
    }
  }
  const [problems, setProblems] = useState<string[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const headingId = useId();
  const dirty = !matchesLaunchers(drafts, launchers);

  function update(key: number, patch: Partial<Omit<Draft, "key">>) {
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
          Prompts sent to task agents. Placeholders: <code>{PROMPT_PLACEHOLDERS.join(" ")}</code>.
        </>
      }
      actions={
        <>
          <TextButton
            onClick={() => {
              setDrafts([...drafts, { key: nextKey, id: "", title: "", harness: "", prompt: "" }]);
              setNextKey(nextKey + 1);
            }}
          >
            Add launcher
          </TextButton>
          <ActionMenu label="More launcher actions" disabled={busy}>
            <button
              type="button"
              onClick={() => {
                setDrafts(toDrafts(DEFAULT_LAUNCHERS, nextKey));
                setNextKey(nextKey + DEFAULT_LAUNCHERS.length);
              }}
            >
              Restore defaults
            </button>
          </ActionMenu>
        </>
      }
    >
      {drafts.length === 0 ? (
        <p className={styles.empty}>
          No launcher. Tasks can still be started by hand with <code>/fctry:start</code>.
        </p>
      ) : (
        <ul role="list" className={styles.launchers}>
          {drafts.map((draft, index) => {
            const name = draft.title.trim() === "" ? `Launcher ${String(index + 1)}` : draft.title;
            const titleId = `${headingId}-${String(draft.key)}`;
            return (
              <li key={draft.key} className={styles.launcher}>
                <h3 id={titleId} className={styles.launcherTitle}>
                  {name}
                </h3>
                <div role="group" aria-labelledby={titleId} className={styles.launcherGrid}>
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
                  <Field
                    label="Harness"
                    hint="A command such as codex --model o3. Empty uses the project's."
                  >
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
                  <TextButton
                    className={styles.remove}
                    aria-label={`Remove launcher ${draft.title.trim() === "" ? String(index + 1) : draft.title}`}
                    onClick={() => {
                      setDrafts(drafts.filter((other) => other.key !== draft.key));
                    }}
                  >
                    Remove
                  </TextButton>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <ActionError message={problems.length === 0 ? failure : problems.join("\n")} />
      <div className={styles.saveRow}>
        <TextButton disabled={busy || !dirty} onClick={save}>
          Save launchers
        </TextButton>
        <span className="t-meta" role="status">
          {dirty ? "Unsaved changes." : saved}
        </span>
      </div>
    </AdminSection>
  );
}
