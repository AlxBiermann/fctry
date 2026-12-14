import { chmodSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FctryError, checkSettingValue } from "@fctry/core";
import type {
  PluginSetting,
  PluginSettingState,
  PluginSettingValue,
  PluginSettingsView,
} from "@fctry/core";
import { z } from "zod";
import { ensurePrivateDir, restrictPrivateFile } from "../../private-files.ts";

// Defaults are functions: zod hands out a default object itself, and these objects are mutated.
/** Values by key, and project-scoped values by project id, then key. */
const valuesSchema = z.object({
  global: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default(() => ({})),
  projects: z
    .record(z.string(), z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])))
    .default(() => ({})),
});
const noValues = () => ({ global: {}, projects: {} });

const jobHistorySchema = z.object({
  lastRunAt: z.string().nullable(),
  lastDurationMs: z.number().nullable(),
  lastError: z.string().nullable(),
});
export type JobHistory = z.infer<typeof jobHistorySchema>;

/** `<home>/plugin-state/<id>.json`: plain setting values and the history of each job. */
const stateSchema = z.object({
  settings: valuesSchema.default(noValues),
  jobs: z.record(z.string(), jobHistorySchema).default(() => ({})),
});
type State = z.infer<typeof stateSchema>;

/** `<home>/secrets/<id>.json` (mode 0600): the plugin's secrets and its secret-typed settings. */
const secretsSchema = z.object({
  secrets: z.record(z.string(), z.string()).default(() => ({})),
  settings: valuesSchema.default(noValues),
});
type Secrets = z.infer<typeof secretsSchema>;

function readJson<T>(file: string, schema: z.ZodType<T>, empty: T): T {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty;
    throw error;
  }
  const parsed = schema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error(`${file} is not valid: ${parsed.error.message}`);
  return parsed.data;
}

/** `record` without `key`. */
function without<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([candidate]) => candidate !== key));
}

/** Writes through a temporary file and a rename, so a reader never sees half a file. */
function writeJson(file: string, value: unknown): void {
  ensurePrivateDir(dirname(file));
  const temporary = `${file}.${String(process.pid)}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, file);
}

/** Repair files from older releases at startup, even for plugins that stay disabled. */
export function protectPluginState(home: string): void {
  const dir = join(home, "plugin-state");
  ensurePrivateDir(dir);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const file = join(dir, entry.name);
    // Links and other users' files are left alone (see `restrictPrivateFile`).
    restrictPrivateFile(file);
  }
}

/** The directory of the plugins' secret files, created only the owner can enter (0700). */
export function secretsDir(home: string): string {
  return join(home, "secrets");
}

/**
 * What fctry keeps for one plugin outside `plugin_kv`: declared setting values and job history
 * in `<home>/plugin-state/<id>.json`, secrets and secret-typed settings in
 * `<home>/secrets/<id>.json` with mode 0600. Both are read once and kept in memory.
 */
export class PluginStateFiles {
  private readonly stateFile: string;
  private readonly secretsFile: string;
  private state: State | null = null;
  private secretsData: Secrets | null = null;

  constructor(home: string, pluginId: string) {
    this.stateFile = join(home, "plugin-state", `${pluginId}.json`);
    this.secretsFile = join(secretsDir(home), `${pluginId}.json`);
  }

  private loadState(): State {
    this.state ??= readJson(this.stateFile, stateSchema, stateSchema.parse({}));
    return this.state;
  }

  private saveState(): void {
    writeJson(this.stateFile, this.loadState());
  }

  private loadSecrets(): Secrets {
    this.secretsData ??= readJson(this.secretsFile, secretsSchema, secretsSchema.parse({}));
    return this.secretsData;
  }

  private saveSecrets(): void {
    writeJson(this.secretsFile, this.loadSecrets());
  }

  // --- secrets -------------------------------------------------------------------------------

  secret(key: string): string | undefined {
    return this.loadSecrets().secrets[key];
  }

  setSecret(key: string, value: string): void {
    if (typeof value !== "string") throw new FctryError("invalid_input", "A secret is a string");
    this.loadSecrets().secrets[key] = value;
    this.saveSecrets();
  }

  deleteSecret(key: string): void {
    const data = this.loadSecrets();
    if (!Object.hasOwn(data.secrets, key)) return;
    data.secrets = without(data.secrets, key);
    this.saveSecrets();
  }

  secretKeys(): string[] {
    return Object.keys(this.loadSecrets().secrets).sort();
  }

  // --- jobs ----------------------------------------------------------------------------------

  job(id: string): JobHistory | null {
    return this.loadState().jobs[id] ?? null;
  }

  setJob(id: string, history: JobHistory): void {
    this.loadState().jobs[id] = history;
    this.saveState();
  }

  // --- settings ------------------------------------------------------------------------------

  /** The stored value of a setting (a secret's in plain text); undefined when none is stored. */
  private stored(setting: PluginSetting, projectId: string | null): PluginSettingValue | undefined {
    const values =
      setting.type === "secret" ? this.loadSecrets().settings : this.loadState().settings;
    const bucket = projectId === null ? values.global : values.projects[projectId];
    return bucket?.[setting.key];
  }

  /**
   * Every setting: the stored value, else the default, else null. A project setting has the
   * value of `projectId`, or its default without one.
   */
  values(
    settings: readonly PluginSetting[],
    projectId: string | null,
  ): Record<string, PluginSettingValue> {
    const result: Record<string, PluginSettingValue> = {};
    for (const setting of settings) {
      const project = setting.scope === "project" ? projectId : null;
      const stored =
        setting.scope === "project" && projectId === null
          ? undefined
          : this.stored(setting, project);
      result[setting.key] =
        stored ?? (setting.type === "secret" ? null : (setting.default ?? null));
    }
    return result;
  }

  /** What commands show: every value with whether it is stored; a secret's value is null. */
  view(settings: readonly PluginSetting[], projectIds: readonly string[]): PluginSettingsView {
    const state = (setting: PluginSetting, projectId: string | null): PluginSettingState => {
      const stored = this.stored(setting, projectId);
      if (setting.type === "secret") return { value: null, set: stored !== undefined };
      return { value: stored ?? setting.default ?? null, set: stored !== undefined };
    };
    const global = settings.filter((setting) => setting.scope !== "project");
    const perProject = settings.filter((setting) => setting.scope === "project");
    return {
      values: Object.fromEntries(global.map((setting) => [setting.key, state(setting, null)])),
      projects:
        perProject.length === 0
          ? {}
          : Object.fromEntries(
              projectIds.map((projectId) => [
                projectId,
                Object.fromEntries(
                  perProject.map((setting) => [setting.key, state(setting, projectId)]),
                ),
              ]),
            ),
    };
  }

  /**
   * Checks every given value against its setting, then stores them all (null clears one).
   * `invalid_input` with one line per problem; nothing is stored then. Returns the changed keys.
   */
  configure(
    settings: readonly PluginSetting[],
    values: Readonly<Record<string, unknown>>,
    projectId: string | null,
  ): string[] {
    const problems: string[] = [];
    const accepted: [PluginSetting, PluginSettingValue][] = [];
    for (const [key, value] of Object.entries(values)) {
      const setting = settings.find((candidate) => candidate.key === key);
      if (setting === undefined) {
        problems.push(`${key}: the plugin declares no setting ${key}`);
        continue;
      }
      if (setting.scope === "project" && projectId === null) {
        problems.push(`${key}: is set per project; pass the project`);
        continue;
      }
      if (setting.scope !== "project" && projectId !== null) {
        problems.push(`${key}: is one value for every project; leave the project out`);
        continue;
      }
      const checked = checkSettingValue(setting, value);
      if (checked.ok) accepted.push([setting, checked.value]);
      else problems.push(checked.message);
    }
    if (problems.length > 0) {
      throw new FctryError("invalid_input", problems.join("\n"));
    }
    let secrets = false;
    let plain = false;
    for (const [setting, value] of accepted) {
      const values =
        setting.type === "secret" ? this.loadSecrets().settings : this.loadState().settings;
      const bucket = projectId === null ? values.global : (values.projects[projectId] ?? {});
      const next =
        value === null ? without(bucket, setting.key) : { ...bucket, [setting.key]: value };
      if (projectId === null) values.global = next;
      else values.projects[projectId] = next;
      if (setting.type === "secret") secrets = true;
      else plain = true;
    }
    if (secrets) this.saveSecrets();
    if (plain) this.saveState();
    return accepted.map(([setting]) => setting.key);
  }

  /** Project ids can be reused. A later registration must not inherit grants or secrets. */
  forgetProject(projectId: string): void {
    const state = this.loadState();
    if (Object.hasOwn(state.settings.projects, projectId)) {
      state.settings.projects = without(state.settings.projects, projectId);
      this.saveState();
    }
    const secrets = this.loadSecrets();
    if (Object.hasOwn(secrets.settings.projects, projectId)) {
      secrets.settings.projects = without(secrets.settings.projects, projectId);
      this.saveSecrets();
    }
  }

  /** Deletes both files (`plugin.remove`). */
  remove(): void {
    rmSync(this.stateFile, { force: true });
    rmSync(this.secretsFile, { force: true });
    this.state = null;
    this.secretsData = null;
  }
}
