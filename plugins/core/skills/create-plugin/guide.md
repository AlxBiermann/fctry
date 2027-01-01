# Create a fctry plugin

The complete reference for writing a fctry plugin, for a coding agent. Every fact here is taken
from the code of the fctry that ships this file. Read it whole once, then work from the
procedure (section 3) and the examples (section 16).

Where this file is:

- In an installed fctry, `plugins/core/skills/create-plugin/guide.md` of the package, copied to
  `~/.fctry/run/skills/core/create-plugin/guide.md`. Over MCP: `skill_read` with
  `uri: "skill://core/create-plugin/guide.md"`. From a shell:
  `fctry skill read skill://core/create-plugin/guide.md`. This copy matches the installed
  version exactly; prefer it.
- On the web, built from the main branch (it can be newer than an installed fctry):
  `https://alxbiermann.github.io/fctry/create-plugin.md`.

## 1. Rules

1. Never approve a plugin. Approval is a human's decision: tell the human to approve it at
   `/plugins/<id>` in the web UI or with `fctry plugin approve <id>`. Never run
   `fctry plugin approve` yourself in the user's fctry home, even though the CLI would let you.
2. Every file you add, change or remove in an approved plugin withdraws the approval. Finish the
   plugin, validate it, then ask for approval once.
3. Never work around a refusal (`forbidden_actor`, `needs_approval`). Report it.
4. Keep the plugin plain ES modules (`.mjs`) checked by TypeScript through JSDoc. There is no
   build step.
5. Never write files into the plugin directory at run time (logs, caches, state): that withdraws
   the approval. Use `fctry.kv`, `fctry.settings`, `fctry.secrets`, or files below
   `fctry.home`.
6. Never use symlinks for skills: a symlinked skill is dropped.

## 2. What do you need?

| You want to                                                                   | Use                                                    | Needs approval | Section |
| ----------------------------------------------------------------------------- | ------------------------------------------------------ | -------------- | ------- |
| A new kind of work with its own stages                                        | process (`processes/<id>.json`)                        | no             | 6       |
| Other skills, limits or an extra stage in an existing process (core/build)    | patch (`patches`)                                      | yes            | 6.3     |
| Block a transition until a condition holds                                    | guard (`fctry.guards.register`) used in a transition   | yes (server)   | 8.2     |
| A shell check in every gate run                                               | gate check (`gateChecks`)                              | yes            | 5.3     |
| A check in JavaScript in every gate run                                       | gate check (`fctry.gate.register`)                     | yes (server)   | 8.3     |
| A command for the web UI, other plugins or agents (MCP tool)                  | command (`fctry.commands.register`, `mcp: true`)       | yes (server)   | 8.4     |
| React to what happens (task created, stage changed, gate finished)            | event listener (`fctry.on`)                            | yes (server)   | 8.5     |
| A shell command on events, without JavaScript                                 | hook (`hooks`)                                         | yes            | 5.6     |
| Sync something on a schedule (an external tracker, an index)                  | scheduled job (`fctry.jobs.register`)                  | yes (server)   | 8.9     |
| A value the human sets (interval, URL, on/off)                                | setting (`settings`, read with `fctry.settings.get`)   | no             | 5.2     |
| A token or password the human enters                                          | setting of `type: "secret"`                            | no             | 5.2     |
| A token the plugin obtains itself                                             | `fctry.secrets`                                        | yes (server)   | 8.8     |
| A button a human clicks on a task                                             | action (`actions`)                                     | yes            | 5.4     |
| A button on the plugin's settings page (send a test, sync now)                | button (`buttons`) and a `human: true` command         | yes (server)   | 5.7     |
| A new runtime or a preset for an existing agent protocol                      | `agentRuntime` with `server`                           | yes            | 8.12    |
| A way to start an agent on a task with a prompt                               | launcher (`launchers`)                                 | yes            | 5.5     |
| A board card, a tab on the task page, a page in the sidebar                   | card / tab / view (`cards`, `tabs`, `views`, `ui.mjs`) | yes (ui)       | 10      |
| Settings UI a form cannot do (connect an account with a check, show a status) | settings page element (`settingsPage`, `ui.mjs`)       | yes (ui)       | 5.8     |
| Instructions an agent follows in a stage, or on request                       | skill (`skills/<name>/SKILL.md`)                       | no             | 7       |
| `/fctry:<id>` in the agent harness                                            | entry skill (`entrySkill: true`)                       | no             | 7       |
| One extra instruction in every agent's brief                                  | brief note (`fctry.brief.register`)                    | yes (server)   | 8.10    |
| Tasks created from outside data                                               | job or command calling `task.import`                   | yes (server)   | 9       |

"Needs approval" is per plugin: one part that needs it makes the whole plugin wait for a human.
A plugin with only skills, processes and settings needs none and an agent may enable it.

A view is a page a person works in; the settings page is where a person configures the plugin. A
plugin whose only page would be its settings declares no view: its settings, buttons and
settings page element all show on its settings page (5.8).

## 3. Procedure

1. **Scaffold.** MCP: `plugin_scaffold` with `id` (kebab-case, starting with a letter, not the
   id of an existing plugin), optional `scope` (`global`, the default, or `project` with
   `project`), and `with`: any of `process`, `server`, `ui`, `agent`. CLI:
   `fctry plugin scaffold <id> --with server --with ui` (`--with` repeats). It writes the plugin
   to `~/.fctry/plugins/<id>/` (or `<repo>/.fctry/plugins/<id>/`), registers it (state
   `disabled` or `needs_approval`) and returns `path` and `files`. With `server` or `ui` it also
   writes `fctry-plugin-sdk.d.ts` (the SDK types of this fctry) and `jsconfig.json`. To change an
   existing plugin instead: `plugin_get` with `id` gives its `path`, manifest and files.
2. **Write** the files under `path`, following sections 4 to 10. Start from the example in
   section 16 closest to what you build. The skeleton is a sample: replace or delete what you
   do not use (the skill `skills/<id>/SKILL.md`, the setting `requireReady`, the guard
   `<id>:ready` and the command `<id>.mark-ready`, the card `fctry-<id>-card`). Keep
   `fctry-plugin-sdk.d.ts` and `jsconfig.json`.
3. **Type-check** (only with `server.mjs` or `ui.mjs`): in the plugin directory run
   `npx -p typescript tsc -p jsconfig.json`. Fix every error. See 8.1 for `zod` and Node types.
4. **Validate**: `plugin_validate` with `path` (CLI: `fctry plugin validate <path>`). Each
   problem has `path` and `message`. Fix all, validate again until `ok: true`.
5. **Add** (only for a directory that is not in a plugin location; a scaffolded plugin is
   already registered): `plugin_add` with `path` (and `scope`, `project`).
6. **Enable or hand over.**
   - The plugin needs no approval (section 2): `plugin_enable` with `id`.
   - It needs approval: stop and tell the human, in one message: the plugin id, what it does,
     what code it runs (server, ui, hooks, shell commands), and "Approve it at
     `<daemon url>/plugins/<id>` or run `fctry plugin approve <id>`". `plugin_enable` answers
     `forbidden_actor` for you; that is expected. Approving also enables it.
7. **Check**: `plugin_get` with `id`: `state` is `enabled`, `error` is null, `jobs` lists your
   jobs, `settings` your settings. `skill_list` shows its skills. Plugin errors at run time are
   in `fctry error list` (CLI) and on the Errors page.
8. **Change while developing**: after any edit, validate, then `plugin_reload` with `id`. A
   plugin that needs approval goes back to `needs_approval` with `approvalReason`
   (`Changed since approval: server.mjs.`) until the human approves again. Batch your changes.
   In the browser, reload the tab after a changed `ui.mjs` was approved (section 10.6).

States of a plugin: `enabled`, `disabled`, `needs_approval`, `error` (with `error`, the message).

## 4. Layout and locations

```
<id>/
  fctry-plugin.json         the manifest (section 5), required
  server.mjs                optional, runs inside the daemon (section 8)
  ui.mjs                    optional, browser ES module with custom elements (section 10)
  lib/*.mjs                 any other modules server.mjs or ui.mjs import by relative path
  processes/<id>.json       process definitions (section 6)
  skills/<name>/SKILL.md    one directory per skill (section 7); other files of it are readable
  fctry-plugin-sdk.d.ts     the SDK types, written by the scaffold
  jsconfig.json             the type check, written by the scaffold
```

| Scope     | Directory                                                            | Applies to                                               |
| --------- | -------------------------------------------------------------------- | -------------------------------------------------------- |
| `global`  | `~/.fctry/plugins/<id>/`                                             | every project                                            |
| `global`  | any directory registered with `plugin_add`                           | every project                                            |
| `global`  | `plugins/<id>/` beside the built-in `plugins/core` (shipped plugins) | every project                                            |
| `project` | `<repo>/.fctry/plugins/<id>/`, or `plugin_add` with `scope: project` | that project's tasks; its listeners hear only its events |

The directory name equals the plugin id. The daemon finds every directory with a
`fctry-plugin.json` in these places when it starts and on `plugin_reload` without `id`.
`plugin_remove` unregisters a plugin and deletes its kv, settings and secrets; its files stay.

## 5. Manifest: `fctry-plugin.json`

Strict JSON; an unknown key is an error. Paths are relative and stay inside the plugin.

| Field             | Type                                 | Required | Limits and meaning                                                                                                                                              | Approval |
| ----------------- | ------------------------------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `schema`          | `1`                                  | yes      | The manifest version.                                                                                                                                           | no       |
| `id`              | string                               | yes      | `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`, equals the directory name. Prefix of its commands (`<id>.<verb>`), guards and checks (`<id>:<x>`), tags.                       | no       |
| `name`            | string                               | yes      | Not blank. Shown in the UI.                                                                                                                                     | no       |
| `version`         | string                               | yes      | Not blank. The browser caches `ui.mjs` per version (10.6).                                                                                                      | no       |
| `description`     | string                               | no       | One sentence, shown on the Plugins page.                                                                                                                        | no       |
| `minFctryVersion` | `"x.y.z"`                            | no       | An older fctry refuses to validate, enable, approve or load it. Set it to `fctry --version` of the fctry you wrote it for.                                      | no       |
| `processes`       | string[]                             | no       | Paths of process files (section 6).                                                                                                                             | no       |
| `patches`         | object[]                             | no       | Changes to processes of other plugins (6.3).                                                                                                                    | yes      |
| `gateChecks`      | `{id, run, fix?, files?}[]`          | no       | Shell gate checks (5.3).                                                                                                                                        | yes      |
| `actions`         | object[]                             | no       | Human-triggered commands on a task (5.4).                                                                                                                       | yes      |
| `agentRuntime`    | `{ fields? }`                        | no       | A runtime for a process role. Requires `server` (8.12).                                                                                                         | yes      |
| `launchers`       | `{id, title, harness?, prompt}[]`    | no       | Ways to start an agent (5.5).                                                                                                                                   | yes      |
| `hooks`           | `{on, run}[]`                        | no       | Shell commands per event (5.6).                                                                                                                                 | yes      |
| `server`          | `"server.mjs"`                       | no       | Exactly this value; the file must exist.                                                                                                                        | yes      |
| `ui`              | `"ui.mjs"`                           | no       | Exactly this value; the file must exist.                                                                                                                        | yes      |
| `settings`        | object[]                             | no       | Declared settings (5.2).                                                                                                                                        | no       |
| `buttons`         | `{command, title, help?}[]`          | no       | Buttons on the plugin's settings page, each running one of its commands (5.7).                                                                                  | no²      |
| `settingsPage`    | `{element}`                          | no       | The plugin's own element on its settings page (5.8).                                                                                                            | no¹      |
| `cards`           | `{<card name>: <tag>}`               | no       | Card name (kebab-case) to custom element tag; a stage with `card: <card name>` shows it (10.1).                                                                 | no¹      |
| `views`           | `{id, title, element}[]`             | no       | Pages at `/views/<pluginId>/<viewId>`, linked in the sidebar.                                                                                                   | no¹      |
| `tabs`            | `{id, title, element, processes?}[]` | no       | Tabs of the task page; `processes` (`<pluginId>/<id>` refs) limits them, all processes without it. A tab with a built-in tab's id is ignored.                   | no¹      |
| `entrySkill`      | `true`                               | no       | `skills/<id>/SKILL.md` becomes `/fctry:<id>` and an MCP prompt. Not for the ids `start`, `pause`, `continue`, `plugins`, `projects`, `gate`, `intake`, `retro`. | no       |

¹ `cards`, `views`, `tabs` and `settingsPage` render only from `ui.mjs`, which needs approval.
² A button runs a command of `server.mjs`, which needs approval.

Ids (`id` of checks, actions, launchers, views, tabs, jobs, guards; stage ids; skill names) are
kebab-case `^[a-z0-9]+(-[a-z0-9]+)*$`. Element tags match `^[a-z][a-z0-9]*(-[a-z0-9]+)+$` and
start with `fctry-<pluginId>-`.

### 5.1 Placeholders

In action `run` and launcher `prompt`: `{task.id}`, `{task.title}`, `{task.branch}`,
`{task.worktree}`, `{project.id}`, `{project.repoPath}`, `{pr.number}`, `{pr.url}`. In an action
each value is shell-quoted. A placeholder without a value (no branch, no pull request) refuses
the action: `invalid_input: run: unresolved placeholder {pr.url}`.

### 5.2 Settings

Each entry `{ key, type, label, help?, scope?, ... }`. The plugin's settings page
`/settings/plugins/<pluginId>` (Settings, Plugins) renders a form from them (5.8);
`fctry plugin configure <id> --values '<json>'` and `fctry plugin settings <id>` do the same from
the CLI. A plugin needs no UI code for its settings.

| `type`    | Extra fields                                           | Value                                                                |
| --------- | ------------------------------------------------------ | -------------------------------------------------------------------- |
| `string`  | `default?: string`                                     | Trimmed text; `""` clears it.                                        |
| `number`  | `default?`, `min?`, `max?`, `integer?: boolean`        | A finite number in range, whole with `integer: true`.                |
| `boolean` | `default?: boolean`                                    | `true` or `false`.                                                   |
| `select`  | `options: {value, label}[]` (at least one), `default?` | One of the option values.                                            |
| `secret`  | none (no `default`)                                    | Text the human enters; stored in the secret file, never shown again. |

- `key`: camelCase `^[a-z][a-zA-Z0-9]*$`, unique. `label`: not blank. `help`: one or two
  sentences under the control.
- A `default` must pass its own checks (`intervalMinutes: must be at most 1440`).
- `scope: "project"`: one value per project; otherwise one value for the plugin.
- `null` resets a setting to its default (clears a secret).
- Read them in `server.mjs` with `fctry.settings.get(projectId?)` (8.7). A secret-typed setting
  comes back in plain text there; it is not in `fctry.secrets`.

### 5.3 Gate checks in the manifest

`{ id, run, fix?, files? }`, the same form as a project's `.fctry/gate.json` checks. The check id
becomes `<pluginId>:<id>`. `run` is a shell command run in the task's worktree (else the
repository) with the gate's scrubbed environment; exit 0 passes, anything else fails with the
last output lines. `fix` is a sentence printed as `fix: <text>` under a failed check. `files` is
a list of globs (`*`, `?`, `**` only, at least one): the check is skipped when no changed file
matches. Plugin checks run after the project's checks in every gate run of every project the
plugin applies to, inside the gate budget (600 s unless the project's `gate.json` sets
`budgetSeconds`).

### 5.4 Actions

`{ id, title, appliesTo: { process, stages? }, run, via, confirm?, onSuccess?: { prState? }, placement? }`.
A human runs an action from a task card, the task's page or a board, or with
`fctry plugin action <plugin> <action> <task>`; there is no tool for agents. It is offered on
tasks of `appliesTo.process` (`<pluginId>/<id>`) in `appliesTo.stages` (all stages without it).
`confirm: true` asks first.

`placement` lists where: `card` (the task's board card), `detail` (the header of the task's
page) or `board`; `["card", "detail"]` without it. A board action, `placement: ["board"]`, is a
text button at the top of the board of `appliesTo.process` and runs without a task: `board`
stands alone, `via` must be `command`, `stages` and `onSuccess` are refused, and the command gets
`{ project }` (the project the board shows) or `{}` (every project) instead of `{ id }`. Its
result is not stored as a note; `fctry plugin action <plugin> <action> --project <id>` runs it
from a terminal. A project plugin's board action shows on its project's board only.

| `via`     | `run` is                                        | Runs                                                                                                                                                                            |
| --------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `daemon`  | a shell command with placeholders               | In the task's worktree, else the repository; stopped after 120 s.                                                                                                               |
| `agent`   | the local id of a launcher in the same manifest | Starts the role’s configured agent for this task with the launcher prompt (5.5).                                                                                                |
| `herdr`   | a shell command with placeholders               | In a herdr terminal.                                                                                                                                                            |
| `command` | a command of this plugin, `<pluginId>.<verb>`   | The daemon calls it with `{ id: <task id> }` as the human; it returns `{ ok: true, lines? }` or `{ ok: false, message, lines? }`. Offered only while the command is registered. |

For shell actions the exit code and the last 40 output lines are stored as a `task.note`. On success,
`onSuccess.prState` (`open`, `merged`, `closed`) is reported for the task's pull request. After a
`via: "command"` action the page shows the `lines` the command answered, else the exit code.
Actions are taken from the manifest the plugin was approved and loaded with, never from a file
changed since.

### 5.5 Launchers

A launcher supplies `{ id, title, harness?, prompt }`. The role determines the runtime. The host
fills the placeholders in `prompt`. With herdr, `harness` can override the command in the terminal.
A task without a runtime still offers the prompt to copy.

For a dedicated start button, put the following entries in the same manifest. A launcher works
with the user's chosen runtime, including one supplied by a different plugin.

```json
{
  "launchers": [
    { "id": "inspect", "title": "Inspect", "prompt": "Find edge cases for {task.id}." }
  ],
  "actions": [
    {
      "id": "check",
      "title": "Find edge cases",
      "appliesTo": { "process": "core/build", "stages": ["ready"] },
      "via": "agent",
      "run": "inspect"
    }
  ]
}
```

A `via: "agent"` action requires a human and a task. The dialog names the role and runtime
and accepts optional instructions for this run. A changed assignment requires a fresh confirmation.
The CLI accepts the same instructions with `fctry plugin action lab check B-14 --steering "Focus on the migration."`.
The host resolves the launcher from the approved manifest, applies task placeholders, then appends
the person's instructions as literal text. It runs the normal `agent.start` checks.
The result reports whether the run started. Follow the conversation in **Agents**. There is
no shell command, board placement or `onSuccess` transition. A plugin cannot grant itself
permission to start arbitrary tasks from a hook or server command.

### 5.6 Hooks

`{ on, run }`. `on` is an event type (9.4), a plugin event of another plugin (`github.synced`,
8.5) or `*`. For an event in a chain of plugin events the hook also gets `FCTRY_EVENT_DEPTH`
(8.5). `run` runs through the shell in the plugin
directory, with the event JSON on stdin and `FCTRY_URL` (`http://127.0.0.1:<port>`) set, for at
most 30 s. A non-zero exit, a start failure or a timeout is recorded as a plugin error. Hooks of
a plugin whose files changed since approval do not run.

A hook acts as an agent. It runs without a terminal, so a `fctry` command in `run` calls the
daemon as `agent`, and so does a request to `FCTRY_URL` without the `x-fctry-actor` header. Neither
can run a human-only command or pass an `actor.human` guard; those stay a person's step in the web
UI or in their own terminal.

### 5.7 Buttons

`{ command, title, help? }`. Each button shows on the plugin's settings page
`/settings/plugins/<pluginId>` (Settings, Plugins), under the settings form (in a section of its
own without settings). A person clicks it, and the daemon runs
`command` with the input `{}` as that person; it works only while the plugin is loaded.

- `command` is a command of this plugin, `<pluginId>.<verb>`, registered in `server.mjs` with
  `human: true`; each command has at most one button. `title`: not blank, the button's text.
  `help`: one sentence beside it.
- The command's result decides what the page shows under the button: an object with a string
  `message` shows that sentence; anything else shows `Done.`. A thrown error shows as the page's
  error line, so throw `fctry.error("conflict", "...")` with a sentence the person can act on.
- While the plugin is not loaded the buttons show disabled with `Approve the plugin to use this.`
  or `Enable the plugin to use this.`. A button whose command `server.mjs` did not register, or
  registered without `human: true`, stays disabled and is recorded as a plugin error when the
  plugin loads (`Button "<title>" cannot run: ...`); the plugin itself loads. Like an action with
  `via: "command"`, a button may name a command the plugin registers and unregisters at run time.
- `plugin.get` lists them as `buttons: [{ command, title, help, available, reason }]`.

Example 16.1 has one (`Sync now`).

### 5.8 Settings page

Settings, Plugins in the web UI lists every plugin that declares `settings`, `buttons` or
`settingsPage`, also while it is disabled or waits for approval. Each has its settings page
`/settings/plugins/<pluginId>`, which shows, in this order:

1. The element `settingsPage.element` from `ui.mjs`, only while the plugin is enabled and
   approved. It gets `project` and `fctry` like a view (10.1).
2. The form of `settings` (5.2); settings with `scope: "project"` get a project picker.
3. The `buttons` (5.7).
4. A link to the plugin page `/plugins/<pluginId>` (files, approval, state).

- The host renders the plugin's `name` as the page title, so the element starts with `h2`
  sections and has no heading of its own above them.
- Put in the element only what a form cannot do (connect an account with a check, show a
  status, list what was synced). Do not repeat declared settings there; the form below shows
  them.
- The tag starts with `fctry-<pluginId>-`, like every element tag.

## 6. Processes and patches

### 6.1 Process file `processes/<id>.json`

```json
{
  "schema": 1,
  "id": "security",
  "kind": "maintain",
  "title": "Security",
  "idPrefix": "S",
  "worktree": "branch",
  "limits": { "maxFixRounds": 2, "maxRedRounds": 3 },
  "detailTabs": ["ticket", "changes", "gates", "activity"],
  "stages": [
    { "id": "inbox", "title": "Inbox", "card": "ticket", "skill": null, "driver": "human" },
    {
      "id": "fixing",
      "title": "Fixing",
      "card": "working",
      "skill": "security/fix",
      "driver": "agent"
    },
    {
      "id": "validating",
      "title": "Validating",
      "card": "gates",
      "skill": null,
      "driver": "system"
    },
    { "id": "done", "title": "Done", "card": "done", "skill": null, "terminal": true }
  ],
  "transitions": [
    { "from": "inbox", "to": "fixing", "guards": [] },
    { "from": "fixing", "to": "validating", "guards": ["worktree.present"] },
    { "from": "validating", "to": "done", "guards": ["gate.green"] },
    { "from": "validating", "to": "fixing", "guards": [] }
  ]
}
```

| Field         | Value                                                                                                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`          | kebab-case; the process is addressed as `<pluginId>/<id>`.                                                                                                                                  |
| `kind`        | `review`, `refine`, `build` or `maintain` puts its tasks on that area's board (`/<kind>/<task id>`); another kind (`^[a-z][a-z0-9-]*$`) has no board.                                       |
| `idPrefix`    | 1 to 3 uppercase letters, unique among all processes (core uses `B`, `X`, `I`, `M`, `F`, `R`). Task ids are `<prefix>-<n>`.                                                                 |
| `worktree`    | `branch` (a new branch from the default branch), `detached` (the default branch, detached; the skill checks out what it needs) or `none`.                                                   |
| `limits`      | `maxFixRounds`, `maxRedRounds`: whole numbers ≥ 0.                                                                                                                                          |
| `detailTabs`  | From `ticket`, `decisions`, `spec`, `changes`, `gates`, `proofs`, `review`, `activity`.                                                                                                     |
| `stages`      | At least one. `id`, `title`, `card`, `skill` (`<pluginId>/<skillName>` or null), `driver` (`human`, `agent`, `system`; required unless `terminal: true`), `role?: "reviewer"`, `terminal?`. |
| `transitions` | `{from, to, guards}`; both stages must exist.                                                                                                                                               |

- `card`: a built-in template (`ready`, `working`, `gates`, `findings`, `pr`, `done`, `ticket`,
  `grill`, `spec`, `bump`) or a card named in your `cards`.
- `driver: "system"` runs the gate on entry. `role: "reviewer"` marks a stage worked by an
  independent reviewer session.
- A task starts in the first stage. Transitions are tried in file order when an agent advances
  without naming the target: put the forward transition first.
- Built-in guards: `spec.valid`, `spec.frozen`, `worktree.present`, `gate.green`,
  `proofs.complete`, `review.submitted`, `review.approved`, `feedback.open`, `feedback.none`,
  `pr.open`, `pr.merged`, `actor.human`, `correction.ruled`. Your guards: `<pluginId>:<id>`
  (8.2).
- A process of a project plugin exists only in that project.

### 6.2 Tasks of your process

Create them with `task.create` / `task.import` and `process: "<pluginId>/<id>"` (section 9).
The stage skills tell the agent what to do; the brief's `next` names the skill of the current
stage.

### 6.3 Patches

```json
{
  "process": "core/build",
  "stageSkills": { "building": "myplugin/build" },
  "limits": { "maxFixRounds": 1 },
  "insertStages": [
    {
      "after": "validating",
      "stage": {
        "id": "audit",
        "title": "Audit",
        "card": "gates",
        "skill": null,
        "driver": "system"
      },
      "guards": ["myplugin:audit-clean"]
    }
  ]
}
```

- `process`: the target, `<pluginId>/<id>`. `stageSkills`: stage id to skill ref, or null for
  none. `limits`: any of the two limits.
- `insertStages` splits the forward transition leaving `after`: `after` to the new stage keeps
  the original guards; the new stage to the original target gets `guards`.
- Patches apply in the order plugins were enabled. A patch naming an unknown process, stage or
  guard puts the plugin in state `error` (troubleshooting, section 14).

## 7. Skills

`skills/<name>/SKILL.md`, one directory per skill:

```markdown
---
name: fix
description: Fix a security advisory in a fctry task. Use when a task of security/security is in its fixing stage.
---

# Fix a security advisory

1. ...

Stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.
```

- Frontmatter: single-line `name` (equal to the directory name) and `description` (what it does
  and when to use it). The description must not contain `: ` or ` #`.
- A skill is read as `skill://<pluginId>/<name>/SKILL.md` (MCP `skill_read`, `skill_list`);
  other files of its directory are readable the same way
  (`skill://<pluginId>/<name>/references/x.md`). Skills of a plugin are listed only while it is
  enabled.
- Name tools by their MCP names (`task_advance`, `gate_get`) and their input fields.
- A stage skill (named in a process stage) ends with the last line of the example above, the
  stop rule, word for word.
- Entry skill: with `entrySkill: true`, `skills/<pluginId>/SKILL.md` becomes `/fctry:<pluginId>`
  in the harness after `fctry skills install` and the MCP prompt `<pluginId>`. Its arguments are
  the text after the command. Parse only the sub-command and its positional arguments. Use the
  remaining text, including further lines, as the user's instructions and context without requiring
  quotes (see `skill://knowledge/knowledge/SKILL.md`). Pass it on to any helper or stage subagent.

## 8. Server API: `server.mjs`

### 8.1 The module

```js
// @ts-check
/** @import { PluginServerApi } from "@fctry/plugin-sdk" */

/** @param {PluginServerApi} fctry */
export default function register(fctry) {
  // register everything here
}
```

- The default export is called once per load with `fctry: PluginServerApi`; it may be async and
  must finish within 10 s. It may import other files of the plugin by relative path: they are
  imported fresh on every load after a change. Packages in the plugin's `node_modules` resolve
  as usual (they are not covered by the approval).
- A throw while loading puts the plugin in state `error` with the message; the daemon keeps
  running. `plugin_reload` drops every registration and imports again.
- Registering anything after the plugin was unloaded throws `Plugin <id> was unloaded`, and so
  do `kv`, `secrets`, `settings.get` and `fctry.call` once the plugin is unloaded: a handler or
  job still waiting when the plugin is disabled, reloaded or removed cannot write any more. Only
  the synchronous part of an `onUnload` function may still use them.
- Types: `fctry-plugin-sdk.d.ts` declares the module `@fctry/plugin-sdk`. `fctry.z` is typed as
  zod v4 when `zod` resolves from the plugin directory (`npm i -D zod`); otherwise it is `any`.
  Node built-ins (`node:fs/promises`) need `npm i -D @types/node` and `"types": ["node"]` in
  `jsconfig.json`. The scaffold's `jsconfig.json` checks `*.mjs` at the plugin root; add
  `"lib/*.mjs"` to its `include` when you use a `lib/` directory. An existing plugin without
  the types copies them from the installed package: `sdk/plugin-sdk.d.ts` (next to `bin/` and
  `plugins/`), saved as `fctry-plugin-sdk.d.ts`; copy again after upgrading fctry.

### 8.2 Members

| Member                | Signature                                                                 | Behaviour, limits, errors                                                                                                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agents`              | `{ register, hasOpen }`                                                   | Register one managed agent runtime and check for open runs (8.12).                                                                                                                                                                               |
| `z`                   | zod v4                                                                    | For command inputs.                                                                                                                                                                                                                              |
| `plugin`              | `{ id, version, dir }`                                                    | `plugin.id`, `plugin.version`, `plugin.dir` (the plugin directory). Read only; never write into it.                                                                                                                                              |
| `home`                | `string`                                                                  | The fctry home (`~/.fctry`). Keep the plugin's own files below `<home>/<plugin id>`.                                                                                                                                                             |
| `url`                 | `string`                                                                  | `http://127.0.0.1:<port>`, no trailing slash, read at load. A task page is `<url>/<area>/<task id>`.                                                                                                                                             |
| `log`                 | `(message, detail?) => void`                                              | A daemon log line `fctry plugin <id>: <message>` (`~/.fctry/logs/daemon.log`).                                                                                                                                                                   |
| `guards.register`     | `(id, fn: GuardFn) => void`                                               | Guard `<pluginId>:<id>`. `fn(ctx: GuardContext)` returns `{ ok: true }` or `{ ok: false, reason }` (one sentence, shown verbatim). 5 s; a throw or timeout fails closed (`Guard <id> failed: ...`).                                              |
| `gate.register`       | `({ id, run(ctx: GateContext) }) => void`                                 | Gate check `<pluginId>:<id>`, run after manifest checks. `run` returns `Promise<{ status: "pass" \| "fail" \| "skip", lines, fix? }>`; at most 200 lines are kept; a throw is a `fail` with its message. `ctx.signal` aborts at the gate budget. |
| `commands.register`   | `({ name, description, input, mcp?, human?, handler }) => void`           | 8.4.                                                                                                                                                                                                                                             |
| `commands.unregister` | `(name) => void`                                                          | Drops a command of this plugin; an action with `via: "command"` naming it is no longer offered.                                                                                                                                                  |
| `on`                  | `(type \| "*", fn) => void`                                               | 8.5.                                                                                                                                                                                                                                             |
| `emit`                | `(name, data?, where?) => FactoryEvent`                                   | 8.5: a plugin event for other plugins.                                                                                                                                                                                                           |
| `onSignal`            | `(name, fn) => void`                                                      | 8.11.                                                                                                                                                                                                                                            |
| `onUnload`            | `(fn) => void`                                                            | Runs on disable, reload, remove, lost approval and daemon stop. Jobs stop by themselves; every other timer, watcher or connection the module opens must end here.                                                                                |
| `kv`                  | `kv.get(key)`, `kv.set(key, value)`, `kv.delete(key)`, `kv.list(prefix?)` | JSON values in the daemon's database, per plugin, synchronous, deleted with the plugin. `list` returns keys. Not for secrets.                                                                                                                    |
| `call`                | `(command, input) => Promise<unknown>`                                    | Runs any command as actor `plugin:<id>` (9.2). Rejects with the command's error (`error.code`, `error.message`).                                                                                                                                 |
| `error`               | `(code, message) => Error`                                                | `code`: `invalid_input`, `not_found` or `conflict`. Throw it from a handler for a refusal the caller can act on: it reaches the caller as `<code>: <message>` and is not recorded as an error.                                                   |
| `brief.register`      | `(fn) => void`                                                            | 8.10.                                                                                                                                                                                                                                            |
| `settings`            | `settings.get`, `settings.set`, `settings.onChange`                       | 8.7.                                                                                                                                                                                                                                             |
| `secrets`             | `secrets.get`, `secrets.set`, `secrets.delete`, `secrets.keys`            | 8.8.                                                                                                                                                                                                                                             |
| `jobs`                | `jobs.register`, `jobs.unregister`, `jobs.run`                            | 8.9.                                                                                                                                                                                                                                             |

`GuardContext`: `task`, `project`, `process` (effective), `transition`, `actor`, `spec` (parsed,
or null), `criteria`, `changeKey`, `gate` (latest gate run or null; `gate.green` is a boolean),
`proofs`, `reviews`, `feedback`, `correctionRule`.

`GateContext`: `task`, `project`, `cwd` (the worktree, else the repository), `changeKey`,
`changedFiles` (repository-relative, `/`-separated), `env` (the scrubbed environment), `signal`.

### 8.3 Guards and gate checks

A guard named in a transition is evaluated with the built-in ones whenever the task advances
along it; all failed reasons come back as `guard_failed`. A guard name in a process or patch
that is neither built in nor `<pluginId>:<id>` fails validation (`guards: unknown guard x`).
Register guards and gate checks synchronously in `register`.

### 8.4 Commands

```js
fctry.commands.register({
  name: "myplugin.recount", // <pluginId>.<verb>; verb ^[a-z][a-z0-9-]*$
  description: "Recount the advisories of a project.",
  input: fctry.z.strictObject({ project: fctry.z.string() }),
  mcp: true, // also the MCP tool myplugin_recount
  human: false, // true: only the web UI or the CLI may call it
  handler: async (input, { actor }) => ({ ok: true }),
});
```

- `input` is parsed before `handler` runs; a failure is `invalid_input` with one
  `<path>: <issue>` line per problem. `handler(input, { actor })` gets the parsed input; its
  return value (JSON) is the result.
- `name` must be `<pluginId>.<verb>` and not a built-in command, else registering throws
  (`Command x must be named <id>.<verb>`, `Command x is a built-in command`).
- `mcp: true` adds the MCP tool `<pluginId>_<verb>` (dots become underscores) while the plugin
  is loaded. `human: true` refuses every actor but `ui` and `cli` with `forbidden_actor`.
- Callers: `fctry.rpc` from `ui.mjs` (as `ui`), MCP agents (as `agent`), other plugins'
  `fctry.call` (as `plugin:<id>`), an action with `via: "command"`, and HTTP:
  `curl -s -X POST <url>/api/rpc/<name> -H 'content-type: application/json' -d '<json>'` (as
  `cli`), answering `{ "ok": true, "result": ... }` or `{ "ok": false, "error": { code, message, reasons? } }`.
- A throw that is not from `fctry.error` becomes `internal: <name> failed: <message>` and is
  recorded as a plugin error.

### 8.5 Events: `fctry.on(type | "*", fn)`

`fn(event: FactoryEvent)` runs after the event was committed, outside the engine's dispatch.
One plugin's listeners get events one after the other, in order. A listener running longer than
10 s is recorded as a plugin error (`A listener of <id> for <type> did not finish within 10 s`)
and the next event goes on without waiting. A throw is recorded as a plugin error. A plugin
never hears `error.reported` events that plugins caused. A project plugin hears its project's
events and events without a project. Event types and their `data`: 9.4. A `type` that is neither
an event type, `*` nor a plugin event name throws.

Plugin events let plugins trigger each other. `fctry.emit(name, data?, where?)` writes the event
`plugin.event` with `data.name` `<pluginId>.<name>`:

- `name`: `^[a-z][a-z0-9_]*$`, without the plugin id (`synced` becomes `github.synced`).
- `data`: a JSON object of at most 16 KiB; it arrives as `event.data.data`.
- `where`: `{ taskId }` (the event lands in that task's activity) or `{ projectId }`; neither
  for a factory-wide event. A project plugin's events belong to its project.
- Every other plugin hears it with `fctry.on("<pluginId>.<name>", fn)` or a hook with that `on`
  (also `*`); the emitting plugin does not. A plugin event name never starts with a core
  namespace (`task`, `gate`, `plugin`, ...), so `fctry.on("task.creatd")` throws instead of
  waiting forever.
- `event.data.depth` counts the plugin events that led to it: an emit inside a listener of a
  plugin event (and anything that listener awaits, commands of other plugins and jobs it runs
  included) is one deeper. The chain also runs through core events: a listener of `task.note`
  hears a note a plugin-event listener wrote at that listener's depth. A hook of an event in a
  chain gets the depth in `FCTRY_EVENT_DEPTH`; the `fctry` CLI sends it back
  (`x-fctry-event-depth`), so a hook's commands stay in the chain; a hook that calls `FCTRY_URL`
  itself sends that header (only a whole number from 0 to 3). Above 3 `emit` throws, so plugins
  cannot trigger each other forever. A job's scheduled runs and loading a plugin start no chain.
- It returns the written event; it throws (a plugin error when uncaught) for a bad name, data that
  is not a JSON object or too large, a task or project that does not exist, a project outside a
  project plugin's own, and a plugin whose id is a core namespace (`review`, `task`, ...), whose
  events would look like core ones.

```js
fctry.emit("synced", { created: 2 }, { projectId: "aletha" }); // in plugin github
fctry.on("github.synced", (event) => fctry.log(`GitHub: ${event.data.data.created} new`)); // in another
```

### 8.6 Errors a plugin records

Thrown listeners, failing jobs, hooks, brief notes and `internal` command failures become rows
of the errors table with source `plugin:<id>` and the event `error.reported`. Read them with
`fctry error list` or on the Errors page.

### 8.7 Settings: `fctry.settings`

| Member                             | Behaviour                                                                                                                                                                                                                                                                         |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `settings.get(projectId?)`         | Every declared setting by key: the stored value, else the default, else null. A `scope: "project"` setting has the value of `projectId`, or its default without one. Secret-typed settings in plain text.                                                                         |
| `settings.set(values, projectId?)` | Stores the given keys; null resets one. All are checked first; any problem throws `invalid_input` with one `key: reason` line each and nothing is stored: unknown key, wrong type, out of range, not an option, a project setting without `projectId`, a plugin setting with one. |
| `settings.onChange(fn)`            | `fn({ projectId, keys })` after every change, from the settings page, `plugin.configure` or `set`. A throw is recorded as a plugin error.                                                                                                                                         |

Plain values live in `<home>/plugin-state/<id>.json`, secret-typed ones in the secret file.
`plugin.get` and `plugin.settings` show `{ values: { key: { value, set } }, projects: { projectId:
{ key: { value, set } } } }`; a secret's `value` is always null there.

### 8.8 Secrets: `fctry.secrets`

`secrets.get(key)` (the value or undefined), `secrets.set(key, value)` (a string),
`secrets.delete(key)`, `secrets.keys()` (never
values). For tokens the plugin obtains itself (a command that checks a token, then stores it).
Stored in `<home>/secrets/<id>.json` (mode 0600, directory 0700), never returned by a command,
deleted by `plugin.remove`. A secret the human types belongs in a `type: "secret"` setting
instead (5.2): `settings.get()` returns it, `secrets.get()` does not.

### 8.9 Jobs: `fctry.jobs`

| Member                                    | Behaviour                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `jobs.register(id, { everyMinutes }, fn)` | `id` kebab-case. `fn({ signal, trigger })` runs every `everyMinutes` minutes counted from the end of the last run; `0` runs it only on request. Registering the same id again replaces interval and function and keeps its history. A negative or non-finite interval throws `Job <id>: everyMinutes must be 0 or more`. |
| `jobs.unregister(id)`                     | Stops the job; a run in flight is aborted.                                                                                                                                                                                                                                                                               |
| `jobs.run(id)`                            | Runs it now (or joins the run in flight) and resolves with its state when it ends; it does not reject when the run fails (see `lastError`). `not_found` for an unknown job.                                                                                                                                              |

- `trigger` is `schedule` or `manual`. A job never overlaps itself.
- The first automatic run comes no sooner than 5 s after the plugin loaded. The time of the last
  run survives daemon restarts.
- A run longer than 10 minutes is aborted through `signal` and fails
  (`Job <id> of <plugin> did not finish within 600 s`). Pass `signal` to `fetch` and stop work
  when it aborts.
- A throw is the job's `lastError`; a new message is also recorded once as a plugin error. A
  successful run clears `lastError`. Unload aborts a run in flight without recording it.
- `plugin.get` shows each job as `{ id, everyMinutes, running, lastRunAt, lastDurationMs, lastError, nextRunAt }`. A human runs one with `fctry plugin run <id> <job>` or on the
  Plugins page; agents cannot.
- To follow a setting, register the job again in `settings.onChange` (example 16.1).

### 8.10 Brief notes: `fctry.brief.register(fn)`

`fn({ task, project, role })` runs for every `task.start` and `task.continue` of a task the
plugin applies to; a non-blank string becomes an entry of the brief's `notes`
(`{ plugin, text }`), null or `""` adds none. 2 s; a throw or timeout is recorded and the note
left out.

### 8.11 Signals: `fctry.onSignal(name, fn)`

Signals say what a person does in the web app without writing an event: `task.opened` when they
open a task's page, `board.opened` when they open a board (also after switching its process or
project). `fn(signal: PluginSignal)` gets `{ name, ts, taskId, projectId, area, process, actor }`:
the task, its project, area and process for `task.opened`; `taskId: null` and the board's
project (null for every project), area and process for `board.opened`.

- A signal is not stored and is not an event: `fctry.on` never sees it, and hooks cannot wait
  for it. The web app sends it with `signal.send`; nothing else does.
- One plugin gets the same signal for the same task (or board) at most once a minute; a reload of
  the page within the minute reaches nobody.
- A listener has 60 s; a throw or timeout is recorded as a plugin error. Work that takes longer
  (a sync of every project) belongs in a job: `fctry.jobs.run(id)` without awaiting it.
- A name other than `task.opened` or `board.opened` throws.

```js
fctry.onSignal("task.opened", async ({ taskId }) => {
  if (taskId !== null) await refreshFromTracker(taskId); // read the outside state now
});
```

### 8.12 Agent runtimes

Run `fctry plugin scaffold lab --with agent` for a working Pi preset and SDK types. The
`agent` part includes `server.mjs`. To offer just a task prompt, use a launcher (5.5).
To provide the runtime itself, declare `agentRuntime` in the manifest and call
`agents.register` once during server registration. A missing or duplicate registration
fails loading. A human reviews the plugin in **Plugins**, then chooses it for a worker or
reviewer in **Settings → Agents → Processes** or in a project's overrides. Enabling a
runtime by itself starts no work.

```json
{
  "schema": 1,
  "id": "lab",
  "name": "Lab",
  "version": "1.0.0",
  "server": "server.mjs",
  "agentRuntime": {
    "fields": [{ "key": "model", "label": "Model", "help": "Leave empty for Pi's default." }]
  }
}
```

`agentRuntime.fields` is optional. Give each field a unique camelCase `key` and a `label`.
The form also supports `required`, `placeholder` and `help`. Use up to 32 fields with plain
string values of up to 2,000 characters each. Use secret settings or `secrets` for credentials.
fctry validates fields at assignment and at launch. It passes only the selected role's
non-empty values to the provider as `options`. A saved role for this example looks like
`{ "kind": "plugin/lab", "options": { "model": "my-model" } }`. A project-scoped plugin
can only be chosen in its project. The bundled T3 Code and herdr plugins keep their existing
runtime ids `t3` and `herdr`.

**For ACP and Pi**, register a synchronous `configure` function (`PluginAgentAdapter`).
It receives `taskId`, `projectId`, `repoPath`, `stage`, `role` and `options`. Return a
non-empty argument array. fctry runs the command directly in the correct working directory
and manages sessions, permissions, messages and shutdown. Keep each argument separate.

```js
// @ts-check
/** @import { PluginServerApi } from "@fctry/plugin-sdk" */

/** @param {PluginServerApi} fctry */
export default function register(fctry) {
  fctry.agents.register({
    configure({ options }) {
      return {
        kind: "pi",
        command: ["pi", "--mode", "rpc", ...(options.model ? ["--model", options.model] : [])],
      };
    },
  });
}
```

**For another protocol**, register `async start(input, emit)` (`PluginAgentProvider`).
Supply exactly one of `start` and `configure`. Each call represents one managed run.

1. Use the same context plus `runId`, `cwd`, `name`, `label`, `home`, `cli` and `prompt`.
   Reopen a previous conversation only when fctry supplies `sessionId`. Respect
   `input.signal` while connecting and call `input.beforePrompt?.()` immediately before
   sending the first prompt. Release resources if startup fails.
2. Return an `AgentHandle` once the first prompt is submitted. Include `sessionId` (or
   `null`), `capabilities`, `prompt`, `interrupt` and `stop`. Support stop, leave
   `terminalAttach` false and implement each advertised feature. Use `steer` for an
   interruption-free steering message. If implementing `followUp`, recheck
   `input.canFollowUp?.()` before sending a queued turn.
3. Call `emit` with a typed `RuntimeEvent` to report a `log`, `model` or `state` change.
   Report `working`, `blocked`, `idle` or `unknown`. Emit a `permission` with a unique
   request id and named options, accept the chosen id via `respond`, then emit `resolved`.
   Register `input.onResponder?.(respond)` if permission can be required during startup.
   Emit `exit` with an error string or `null` when the session ends. Completing a turn
   leaves task progress to the normal process.
4. Release resources in `stop` and remove shared listeners in `onUnload`. Use
   `agents.hasOpen()` before changing shared connection settings. Finish open runs before
   disabling, reloading or removing their provider. A disabled assignment stays saved and
   cannot silently switch to another runtime.

## 9. Tasks from a plugin

### 9.1 Create and update

`fctry.call("task.import", { project, tasks })` creates several tasks in one transaction and
returns `[{ id, existed }]` in input order. Each task:

| Field      | Type                                                  | Meaning                                                                                                 |
| ---------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `process`  | `<pluginId>/<id>`                                     | The process (`core/refine`, `core/build`, yours). Give `process` or `kind`.                             |
| `kind`     | string                                                | Picks the first enabled process of that kind, `core/*` first.                                           |
| `title`    | string, not blank                                     | One line.                                                                                               |
| `ticket`   | `{ source, externalId?, url?, title, body, labels? }` | Where it came from. `source` free text (`tracker`, `github:owner/repo`); `body` required (may be `""`). |
| `spec`     | string                                                | Spec Markdown (Goal, Scope, Proof criteria).                                                            |
| `input`    | object                                                | Process-specific input, checked against the process's schema (`core/review`, `core/maintain`).          |
| `priority` | integer                                               | Lower comes first; 2 by default.                                                                        |

- **Idempotence**: a task whose `ticket.source` and `ticket.externalId` equal those of a task of
  the same project that is not cancelled is not created again; its entry is
  `{ id: <existing>, existed: true }`. A cancelled task does not count: the next import creates
  a new one. Without `externalId` every call creates a task. So a sync job imports the whole
  external list every run and lets fctry skip the known items.
- One invalid task refuses the whole call with `invalid_input` and paths like
  `tasks.2.ticket.title: ...`.
- `task.create` is the same for one task (`{ project, ...task }` → `{ id, existed }`).
- `task.update { id, title?, priority?, ticket?, input?, worktree? }` changes fields and writes a `task.updated` event. A plugin may set `worktree.path` and `worktree.branch` only while the task has none recorded, and fctry then records the base ref itself (the default branch, a pull request's base for a review); `worktree.baseRef` and any change of a recorded worktree are a human's.
- `task.note { id, text }` adds a line to the task's activity (event `task.note`).
- `task.cancel { id, note? }` cancels it. `pr.set { id, number, url, state, ci?, ... }` reports
  its pull request.
- `task.list { project?, kind?, process?, stage?, status?, limit? }` lists summaries;
  `task.get { id }` returns one with its process, project and newest events.
- `project.list {}` lists projects (`id`, `name`, `repoPath`, `defaultBranch`, ...).

### 9.2 Which commands a plugin may call

`fctry.call` runs any command of the registry and of loaded plugins as actor `plugin:<id>`,
except those only a human may run, which answer `forbidden_actor: Only a human can run <name>.`:
`plugin.action`, `plugin.approve`, `plugin.file`, `plugin.configure` (use `fctry.settings.set`
for the own settings), `plugin.run` (use `fctry.jobs.run`), `project.update`, `project.remove`,
`review.select`, `settings.set`, `decision.answer`, `task.resolve`, `task.override`, `task.reopen`, and plugin
commands registered with `human: true`. `plugin.enable` of a plugin that needs approval refuses
non-humans. `spec.set` refuses non-humans in a human-driven stage and on a frozen spec.

The full list of commands with their inputs: `fctry <group> --help` (CLI) or the MCP tool list;
a plugin calls a command by its dotted name (`task.import`), not the MCP name (`task_import`).

### 9.3 Error codes

`invalid_input`, `not_found`, `guard_failed`, `conflict`, `forbidden_actor`,
`herdr_unavailable`, `plugin_error`, `internal`. A rejection of `fctry.call` and of `fctry.rpc`
carries `code`, `message` and, for `guard_failed`, `reasons`.

### 9.4 Events

`FactoryEvent` is `{ id, ts, projectId, taskId, type, actor, data }`.

| Type                    | `data`                                                                         |
| ----------------------- | ------------------------------------------------------------------------------ |
| `project.added`         | `name`, `repoPath`                                                             |
| `project.removed`       | `name`                                                                         |
| `task.created`          | `kind`, `process`, `stage`, `title`, `parentTaskId`                            |
| `task.started`          | `sessionId`, `role`                                                            |
| `task.stage_changed`    | `from`, `to`, `forced`, `override?`                                            |
| `task.status_changed`   | `from`, `to` (`active`, `paused`, `needs_human`, `done`, `cancelled`)          |
| `task.paused`           | `handoverId`, `summary`, `override?`                                           |
| `task.continued`        | `sessionId`, `handoverId`, `override?`                                         |
| `task.needs_human`      | `reason`, `override?`                                                          |
| `task.resolved`         | `action`, `note`                                                               |
| `task.overridden`       | `fromStage`, `fromStatus`, `stage`, `status`, `mode?`, `note`, `handoverId?`   |
| `task.cancelled`        | `note`, `override?`                                                            |
| `task.reopened`         | `stage`                                                                        |
| `task.note`             | `text`                                                                         |
| `task.updated`          | `fields`, `worktree` (`field`, `from`, `to` per changed worktree field), `via` |
| `spec.updated`          | `valid`                                                                        |
| `spec.frozen`           | `hash`                                                                         |
| `spec.criteria_changed` | `reason`, `hash`                                                               |
| `decision.added`        | `decisionId`, `kind`                                                           |
| `decision.asked`        | `decisionId`, `question`                                                       |
| `decision.answered`     | `decisionId`                                                                   |
| `gate.started`          | `runId`, `trigger`, `checks`                                                   |
| `gate.check_finished`   | `runId`, `check` (`id`, `status`, `lines`, `fix`, `reason`, `durationMs`)      |
| `gate.finished`         | `runId`, `green`, `failed`                                                     |
| `proof.recorded`        | `proofId`, `criterionId`, `kind`, `passed`                                     |
| `proof.removed`         | `proofId`, `criterionId`, `kind`, `passed`, `reason`                           |
| `review.submitted`      | `reviewId`, `round`, `verdict`, `sessionId`                                    |
| `finding.resolved`      | `findingId`, `resolution`                                                      |
| `feedback.added`        | `feedbackIds`                                                                  |
| `pr.updated`            | `number`, `state`, `ci`, `comments`                                            |
| `session.started`       | `sessionId`, `role`, `agentLabel`                                              |
| `session.ended`         | `sessionId`, `reason`                                                          |
| `agent.state_changed`   | `name`, `from`, `to`                                                           |
| `agent.model_changed`   | `name`, `runId`, `model`, `effort`                                             |
| `plugin.loaded`         | `pluginId`, `version`                                                          |
| `plugin.error`          | `pluginId`, `message`                                                          |
| `plugin.event`          | `pluginId`, `name` (`<pluginId>.<name>`), `data`, `depth` (8.5)                |
| `correction.added`      | `correctionId`, `class`, `source`                                              |
| `error.reported`        | `errorId`, `source`, `message`                                                 |

## 10. UI: `ui.mjs`

### 10.1 Where elements appear

`ui.mjs` is a browser ES module that defines the custom elements the manifest names. The web UI
imports it only for an enabled, approved plugin that declares `ui`.

| Manifest       | Where                                                                                                                                                                                                                                                                        | Properties set     |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `cards`        | Inside the host's card frame on the board (the frame shows id and title), for every stage of the plugin's own processes with that `card` (also a built-in name, which it then replaces), and for a card name that is not built in in any process (a stage a patch inserted). | `task`, `fctry`    |
| `tabs`         | A tab of the task page, for the processes in `processes` (all without it).                                                                                                                                                                                                   | `task`, `fctry`    |
| `views`        | A page `/views/<pluginId>/<viewId>`, linked in the sidebar; the host renders `title` as the page title.                                                                                                                                                                      | `project`, `fctry` |
| `settingsPage` | On the plugin's settings page `/settings/plugins/<pluginId>`, above the generated form (5.8).                                                                                                                                                                                | `project`, `fctry` |

- `task`: the `task.get` result (`TaskDetail`: the task, `process`, `project`, `area`, `gate`,
  `feedback`, newest `events`, `next`, `humanNext`).
- `project`: the project selected in the sidebar, or null for all projects (views and the
  settings page).
- The host sets the properties after it created the element and again on every change, and
  `fctry` anew when the theme changes. Implement them as setters; render from them.
- An element not defined within 3 s shows `Plugin <id> did not define <tag>.` instead.

### 10.2 Host API: `fctry: PluginUiHost`

| Member      | Signature                               | Behaviour                                                                                                                                                                                                                                                                                        |
| ----------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `rpc`       | `(name, input) => Promise<unknown>`     | Runs a command (built-in or a plugin's) as the human at the UI (`ui`). Rejects with `{ code, message, reasons }`. `plugin.approve` is refused (`forbidden_actor`).                                                                                                                               |
| `navigate`  | `(path) => void`                        | In-app navigation (`/build/B-14`, `/settings/plugins/<id>`).                                                                                                                                                                                                                                     |
| `theme`     | `"paper" \| "ink"`                      | Colours follow the tokens by themselves; read it only for images.                                                                                                                                                                                                                                |
| `styles`    | `CSSStyleSheet`                         | The shared classes (10.3), for `shadowRoot.adoptedStyleSheets`.                                                                                                                                                                                                                                  |
| `el`        | `(tag, props?, ...children) => element` | A key that is a property of the element is set as property (`className`, `textContent`, `value`, `checked`, `disabled`, `onclick`), any other as attribute (`for`, `data-*`, `aria-*`, `role`). Null/undefined values, and null, undefined and false children, are skipped; strings become text. |
| `markdown`  | `(text) => Promise<HTMLDivElement>`     | A `div.md` from the app's renderer (CommonMark and GFM tables, task lists, strikethrough). Raw HTML is dropped; only `http`, `https`, `mailto` links stay links (new tab, `rel="noreferrer noopener"`); images become their alt text.                                                            |
| `on`        | `(type \| "*", fn) => () => void`       | `fn(event)` for each event of the page's event stream (`type` may also be a plugin event like `github.synced`); returns the function that stops it. Stop it in `disconnectedCallback`.                                                                                                           |
| `errorText` | `(error) => string`                     | The sentence the app shows for a failed call: the message, then each reason on its own line.                                                                                                                                                                                                     |

### 10.3 Shared classes (`fctry.styles`)

| Class     | Use                                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------------------- |
| `lamp`    | A gate lamp: `span.lamp` with `data-s` `ok`, `fail`, `skip`, `wait`, `run`; `data-green` turns `ok` green. |
| `verdict` | The verdict bar; `data-fill="hold"` or `"go"` fills it.                                                    |
| `kv`      | Key and value rows: `dl.kv > div > dt + dd`.                                                               |
| `panel`   | Machine output (`pre.panel`); a first child `.caption` names the command or file.                          |
| `button`  | The primary button; `data-variant="text"` the underlined text button.                                      |
| `field`   | A stacked label, control and hint: `div.field > label.label + .control + p.meta`.                          |
| `label`   | The label of a field.                                                                                      |
| `control` | An `input`, `textarea` or `select`.                                                                        |
| `select`  | `span.select` around a `select.control`; draws the arrow.                                                  |
| `check`   | `div.check > input[type=checkbox] + label + p.meta?`.                                                      |
| `error`   | A refusal: `p.error` with `role="alert"`.                                                                  |
| `meta`    | Quiet small text.                                                                                          |
| `mono`    | Machine text: ids, paths, commands.                                                                        |
| `md`      | The output of `markdown`.                                                                                  |

### 10.4 Look native

- Use a shadow root, adopt `fctry.styles`, and style anything else with the tokens; they
  inherit into shadow roots and follow the theme: `--bg`, `--surface`, `--surface-2`, `--line`,
  `--text`, `--text-quiet`, `--text-faint`, `--control-line`, `--go`, `--go-text`, `--hold`,
  `--hold-text`, `--on-signal`, `--machine-bg`, `--machine-bar`, `--machine-text`, `--sans`,
  `--mono`, `--target` (2.75rem, the minimum height of a control), `--pad`, `--move-ease`.
  Never a raw colour.
- Type sizes only from the scale: `--fs-machine` (0.75rem, machine text), `--fs-meta`
  (0.8125rem), `--fs-card` (0.9375rem, cards and tables), `--fs-body` (1.0625rem),
  `--fs-object` (1.25rem, weight 700, object titles). `--fs-view` (2rem) is the view title,
  which the host renders: do not render your own page heading.
- Green (`--go`) means a green gate, proven, approved or merged; red (`--hold`) means a red
  check, held, needs a human or failed. Never for decoration, selection, links or charts. Text
  on a `--go` or `--hold` fill is `--on-signal`.
- Radius 0, no shadows, no gradients. Sentence case everywhere: no all-caps, no eyebrow label
  above a heading, no meta strings joined with middle dots, no arrow glyph on links or buttons.
- `--mono` (or `.mono`) only for machine text: task ids, branch names, commands, paths, check
  ids. Never for labels or counts.
- Show a refusal with `p.error[role=alert]` and `fctry.errorText(error)`; an empty state as one
  `p.meta` sentence.

### 10.5 Module rules

- Define each tag once: `if (customElements.get(TAG) === undefined) customElements.define(TAG, Cls);`.
- `ui.mjs` may import other `.mjs` / `.js` files of the plugin by relative path (`./lib/x.mjs`).
  Bare imports (`lit`) and files in `node_modules` are not served: bundle nothing, import
  nothing from npm.
- Each module is served from `/api/plugins/<id>/<path>` only while the plugin is enabled and
  approved and the file's bytes are the approved ones; otherwise it is a 404 and the elements
  show the fallback sentence.

### 10.6 Caching

A page imports `ui.mjs` once per plugin `id@version`. After a changed `ui.mjs` was approved,
reload the browser tab (or raise `version`) to see it.

## 11. Approval

- A manifest with `server`, `ui`, `hooks`, `patches`, `gateChecks`, `actions` or `launchers`
  needs a human's approval before it can be enabled. Approval also enables the plugin.
- What the human sees on `/plugins/<id>`: "This plugin waits for your approval before it runs.",
  the reason (`approvalReason`), what it declares (server code, interface code, hooks, process
  patches, gate checks, actions, launchers, processes, settings, scheduled jobs), and every file
  with Show file. The button is Approve and enable. CLI: `fctry plugin get <id>`,
  `fctry plugin file <id> <path>`, `fctry plugin approve <id>`.
- Approval stores the sha256 of every file of the plugin directory except `node_modules` and
  names starting with a dot (not listed at all). Files over 1 MiB are listed with
  `covered: false` and not hashed. A symlink to a file counts as that file; a symlink to a
  directory is not followed.
- Any covered file added, changed or removed withdraws the approval: the plugin is unloaded, its
  state becomes `needs_approval`, and `approvalReason` names the files
  (`Changed since approval: server.mjs, lib/api.mjs (new).`). The check runs on `plugin.list`,
  `plugin.get`, `plugin.enable`, `plugin.reload`, every load, and before hooks run. Only the
  plugins shipped with fctry (beside `plugins/core`) keep their approval, and only when an update
  changes the installed fctry version with their files; an edit there withdraws it too. Plugins in
  `~/.fctry/plugins`, added with `plugin.add` or in `.fctry/plugins` never keep it.
- An approval made before fctry hashed every file reads `fctry now approves every file of a
plugin, not only fctry-plugin.json, server.mjs and ui.mjs. Review the files and approve it
again.`
- Server code runs inside the daemon with the user's rights; shell commands run on the user's
  machine. Say so when you ask for approval.

## 12. Commands about plugins

| Command (MCP tool)                                                                                                                                                    | Who                                      | Does                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `plugin.scaffold {id, scope?, project?, with?}` (`plugin_scaffold`)                                                                                                   | anyone                                   | Writes and registers a skeleton (3).                                                                                                                   |
| `plugin.validate {path}` (`plugin_validate`)                                                                                                                          | anyone                                   | `{ ok, problems: [{ path, message }] }`.                                                                                                               |
| `plugin.add {path, scope?, project?}` (`plugin_add`)                                                                                                                  | anyone                                   | Registers a directory; it starts disabled.                                                                                                             |
| `plugin.list`, `plugin.get {id}` (`plugin_list`, `plugin_get`)                                                                                                        | anyone                                   | Summary with `state`, `error`, `needsApproval`, `approvalReason`; detail with manifest, `files`, `settings`, `jobs`, `buttons`, `processes`, `skills`. |
| `plugin.enable`, `plugin.disable`, `plugin.reload {id?}`, `plugin.remove`                                                                                             | anyone (enable refuses without approval) | `reload` without `id` rescans every location.                                                                                                          |
| `plugin.settings {id}`                                                                                                                                                | anyone                                   | The settings view (8.7).                                                                                                                               |
| `plugin.approve {id}`, `plugin.configure {id, project?, values}`, `plugin.run {id, job}`, `plugin.file {id, path}`, `plugin.action {plugin, action, task?, project?}` | human                                    | CLI `fctry plugin <verb>` or the web UI.                                                                                                               |
| `signal.send {name, task?, area?, project?, process?}`                                                                                                                | human                                    | What the web app sends when a page opens (8.11).                                                                                                       |

## 13. Testing a plugin

How the shipped plugins are tested (in the fctry repository):

- Engine tests `packages/engine/src/modules/plugins/<id>.test.ts` (Vitest): `fixture([tasksModule,
pluginsModule])` from `packages/engine/src/modules/tasks/test-helpers.ts` gives a temporary
  home, a git repository `demo` and an engine; `f.call("plugin.add", { path })` and
  `f.call("plugin.approve", { id })` (actor `cli`) load the plugin; then the test calls its
  commands, runs its jobs with `plugin.run`, and reads `f.engine.store`.
- Logic in a separate module (`plugins/notify/notifier.mjs`) is imported directly and unit
  tested with fakes.
- UI elements are tested in happy-dom (`apps/web/src/features/plugin-ui/github-ui.test.tsx`).
- `pnpm exec tsc --noEmit -p packages/plugin-sdk` type-checks every `plugins/*/*.mjs`.
- The examples of this guide are extracted and loaded by
  `packages/engine/src/modules/plugins/guide.test.ts`.

Outside the repository:

1. Type-check with `npx -p typescript tsc -p jsconfig.json`.
2. Keep logic in plain modules that take what they need as arguments, and test them with
   `node --test`, passing a fake for the part of `fctry` they use:

   ```js
   // sync.test.mjs: run with node --test
   import { test } from "node:test";
   import assert from "node:assert/strict";
   import { toTasks } from "./lib/sync.mjs";

   test("maps feed items to tasks with a stable ticket", () => {
     const [task] = toTasks([{ id: 7, title: "Fix login" }]);
     assert.equal(task.ticket.externalId, "7");
   });
   ```

3. End to end, in a throwaway fctry home with its own daemon on a free port, never the user's:
   `export FCTRY_HOME=$(mktemp -d)`, `fctry up --port 4791`, `fctry project add <repo>`,
   `fctry plugin add <dir>`, `fctry plugin approve <id>` (allowed here: it is your own throwaway
   home), `fctry plugin configure <id> --values '{...}'`, `fctry plugin run <id> <job>`,
   `fctry plugin get <id>`, `fctry error list`, then `fctry down` and delete the directory.

## 14. Troubleshooting

| Symptom or error text                                                                                                                                                   | Cause                                                                                                                                      | Fix                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `fctry-plugin.json: does not exist` / `is not valid JSON: ...`                                                                                                          | Wrong directory or broken JSON.                                                                                                            | Validate the directory that holds the manifest; fix the JSON.                             |
| `fctry-plugin.json: Unrecognized key: "x"`                                                                                                                              | A key the manifest does not have (strict).                                                                                                 | Remove it or fix its spelling (section 5).                                                |
| `fctry-plugin.json: id: x must equal the directory name y`                                                                                                              | Directory and id differ.                                                                                                                   | Rename one.                                                                               |
| `fctry-plugin.json: minFctryVersion: <name> needs fctry x or later; this is fctry y. ...`                                                                               | The plugin wants a newer fctry.                                                                                                            | Lower `minFctryVersion` to `fctry --version`, or the user updates fctry.                  |
| `server.mjs: does not exist`, `processes/x.json: does not exist`                                                                                                        | The manifest names a missing file.                                                                                                         | Create it or fix the path.                                                                |
| `skills/x/SKILL.md: needs a name in its frontmatter` / `name: a must equal the directory name x` / `needs a description in its frontmatter`                             | Frontmatter missing or wrong.                                                                                                              | Section 7.                                                                                |
| `skills/<id>/SKILL.md: does not exist; entrySkill needs the skill named like the plugin`                                                                                | `entrySkill: true` without the skill.                                                                                                      | Add `skills/<id>/SKILL.md`.                                                               |
| `entrySkill: <id> is an entry skill of fctry itself`                                                                                                                    | The id is `start`, `pause`, `continue`, `plugins`, `projects` or `intake`.                                                                 | Pick another id.                                                                          |
| `cards.x: must start with fctry-<id>-` / `expected a custom element tag like fctry-<plugin>-card`                                                                       | Tag prefix or form.                                                                                                                        | Tags are `fctry-<id>-<name>`.                                                             |
| `actions.0.run: must name a command of this plugin, <id>.<verb>`                                                                                                        | `via: "command"` names another plugin's command or a shell line.                                                                           | Use your own `<id>.<verb>`.                                                               |
| `buttons.0.command: must name a command of this plugin, <id>.<verb>` / `x has a button already` / `buttons.0.title: must not be blank`                                  | Button declaration.                                                                                                                        | Section 5.7.                                                                              |
| Plugin error `Button "x" cannot run: server.mjs does not register <cmd>.` / `<cmd> is registered without human: true.`                                                  | The button's command is missing at load, or open to agents.                                                                                | Register it in `server.mjs` with `human: true`.                                           |
| `settings.0.key: expected a camelCase key like intervalMinutes` / `x is declared twice` / `settings.0.default: x: must be at most n` / `needs at least one option`      | Setting declaration.                                                                                                                       | Section 5.2.                                                                              |
| `processes/x.json#stages.1: card: unknown card c` / `skill: unknown skill s`                                                                                            | A card neither built in nor in `cards`; a skill ref that does not exist.                                                                   | Use a built-in card or declare it; create the skill or fix `<pluginId>/<name>`.           |
| `processes/x.json#transitions.0: guards: unknown guard g`                                                                                                               | Typo, or another plugin's guard that is not loaded.                                                                                        | Built-in guards or `<pluginId>:<id>`.                                                     |
| `driver: a stage that is not terminal needs a driver` / `x is not a stage of this process`                                                                              | Process shape.                                                                                                                             | Section 6.1.                                                                              |
| `idPrefix: S is already used by core/build` / `is used by another process of this plugin`                                                                               | Prefix clash.                                                                                                                              | Pick a free 1 to 3 letter prefix.                                                         |
| `fctry-plugin.json#patches.0: process: unknown process p` / `stageSkills.s: unknown skill k`                                                                            | Patch target or skill missing.                                                                                                             | Fix the ref; the target plugin must be enabled.                                           |
| `fctry-plugin.json#actions.0: appliesTo.process: unknown process p`                                                                                                     | Action names a process that does not exist.                                                                                                | Fix the ref.                                                                              |
| State `error`: `Process p has no stage s` / `already has a stage s` / `Stage s of process p has no forward transition to split` / `A patch names the unknown process p` | A patch does not fit the effective process (another patch may have changed it).                                                            | Fix `after` / the stage id; `plugin_reload`.                                              |
| `forbidden_actor: This plugin runs code or shell commands, or changes a process. A human approves it on the Plugins page.`                                              | You called `plugin_enable` on a plugin that needs approval.                                                                                | Expected. Ask the human to approve (3, step 6).                                           |
| `conflict: ... Approve it with "fctry plugin approve <id>" or on the Plugins page.`                                                                                     | A human enabled without approving.                                                                                                         | The human runs `fctry plugin approve <id>`.                                               |
| State `needs_approval`, `approvalReason: Changed since approval: ...`                                                                                                   | A covered file changed after approval (your edit, or the plugin writes into its own directory).                                            | Finish the change; the human approves again. Never write files into the plugin directory. |
| State `error`: `server.mjs has no default export function`                                                                                                              | No `export default function`.                                                                                                              | Section 8.1.                                                                              |
| State `error`: `server.mjs did not finish loading within 10 s`                                                                                                          | `register` awaits slow work.                                                                                                               | Register first; do slow work in a job or listener.                                        |
| State `error`: `Command x must be named <id>.<verb>` / `Command x is a built-in command`                                                                                | Command name.                                                                                                                              | `<pluginId>.<verb>`.                                                                      |
| State `error`: `Guard id X must be a kebab-case id (a-z, 0-9, -)` (also `Gate check id`, `Job id`)                                                                      | Id form.                                                                                                                                   | Kebab-case ids.                                                                           |
| State `error`: `Job x: everyMinutes must be 0 or more`                                                                                                                  | Interval from a missing setting (`NaN`, negative).                                                                                         | Fall back to a number: `typeof v === "number" ? v : 0`.                                   |
| State `error`: `fctry-plugin.json has id x, but the plugin is y`                                                                                                        | Manifest id changed after registration.                                                                                                    | Keep the id; to rename, remove and add again.                                             |
| `Plugin x was unloaded` in the errors                                                                                                                                   | A timer, callback or pending handler registers, writes `kv` or `secrets`, or calls `fctry.call` after unload.                              | End timers in `onUnload`; pass an abort signal to slow work and stop when it fires.       |
| `internal: <name> failed: <message>`                                                                                                                                    | A command handler threw a plain error.                                                                                                     | Throw `fctry.error("invalid_input" \| "not_found" \| "conflict", sentence)` for refusals. |
| `not_found: Unknown command x`                                                                                                                                          | The plugin is not loaded (disabled, `needs_approval`, `error`) or a typo.                                                                  | Check `plugin_get`; spell `<id>.<verb>`.                                                  |
| `forbidden_actor: Only a human can run <name>.`                                                                                                                         | Human-only command from a plugin or agent (9.2).                                                                                           | Use the plugin API equivalent or leave it to the human.                                   |
| `invalid_input: tasks.0.ticket.body: ...`                                                                                                                               | `task.import` input.                                                                                                                       | Section 9.1 (`body` is required, may be `""`).                                            |
| `invalid_input: x: the plugin declares no setting x` / `is set per project; pass the project` / `is one value for every project; leave the project out`                 | `settings.set` / `plugin.configure`.                                                                                                       | Declare it; pass or drop `projectId`.                                                     |
| `Guard <pluginId>:x failed: no answer within 5 s` / `Guard ... failed: <message>`                                                                                       | Guard slow or throwing; it fails closed.                                                                                                   | Keep guards fast and pure; precompute in listeners or jobs.                               |
| `A listener of x for t did not finish within 10 s`                                                                                                                      | Slow listener.                                                                                                                             | Start the work and return; or use a job.                                                  |
| `Job j of x did not finish within 600 s` (job `lastError`)                                                                                                              | A run over 10 minutes.                                                                                                                     | Pass `signal` to `fetch`; split the work.                                                 |
| `Hook "cmd" of x exited n: ...` / `could not start` / `did not finish within 30 s`                                                                                      | Hook command.                                                                                                                              | Test the command in the plugin directory with an event on stdin.                          |
| `Brief note of x gave no answer within 2 s`                                                                                                                             | Slow brief function.                                                                                                                       | Compute ahead; return a cached string.                                                    |
| `conflict: Plugin x is not loaded. Enable it first.` (`plugin.run`) / `not_found: Plugin x has no job j`                                                                | Plugin not enabled, or the job is not registered (yet).                                                                                    | Enable; register the job in `register`.                                                   |
| `<title> is not available: the command x is not registered.` / `x did not return { ok, message?, lines? }`                                                              | `via: "command"` action.                                                                                                                   | Register the command; return `{ ok, message?, lines? }`.                                  |
| `<title> does not apply to T in stage s.`                                                                                                                               | Action used outside `appliesTo`.                                                                                                           | Fix `appliesTo`.                                                                          |
| `invalid_input: run: unresolved placeholder {pr.url}`                                                                                                                   | A placeholder without a value for this task.                                                                                               | Restrict the action's stages, or leave the placeholder out.                               |
| UI shows `Plugin x did not define fctry-x-y.`                                                                                                                           | `ui.mjs` not served (not approved, changed since approval, not enabled), failed to import (syntax error, bare import), or the tag differs. | Check `plugin_get`; open `<url>/api/plugins/<id>/ui.mjs`; match the tag; reload the tab.  |
| Changed `ui.mjs` does not show                                                                                                                                          | The page cached `id@version`.                                                                                                              | Reload the tab or raise `version`.                                                        |
| Plugin skills missing in `skill_list`                                                                                                                                   | Plugin not enabled.                                                                                                                        | Enable (or approve).                                                                      |

## 15. Shipped plugins as worked examples

They lie in `plugins/` of the installed package (beside `plugins/core`) and of the repository.

| Plugin      | Files                                                           | Demonstrates                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core`      | `processes/*.json`, `skills/*`, manifest `actions`, `launchers` | Processes, stage skills, entry skills, an `herdr` action, launchers. No code.                                                                                                                                                                                                                                                                                                                         |
| `notify`    | `server.mjs`, `notifier.mjs`                                    | Events (`on("*")`), declared boolean and string settings with `onChange`, `onUnload`, logic in a testable module, and a declared button for its `human: true` test command. No UI code: its settings page is generated.                                                                                                                                                                               |
| `github`    | `server.mjs`, `ui.mjs`                                          | A connector: a token kept with `secrets` through a `human: true` command, a scheduled `sync` job following a setting, `task.import` with `kv` bookkeeping, `pr.set`, a `via: "command"` action switched with `commands.register`/`unregister`, board actions, `onSignal` for opened tasks and boards, `emit` of `github.synced`, a settings page element for the connection beside declared settings. |
| `knowledge` | `server.mjs`, `ui.mjs`, `skills/*`                              | Storage below `fctry.home`, MCP tools (`mcp: true`), an entry skill with sub-commands, `brief.register`, a view with search and Markdown.                                                                                                                                                                                                                                                             |
| `sessions`  | `server.mjs`, `readers.mjs`, `store.mjs`, `ui.mjs`              | Jobs reading local files, storage, settings per source on its generated settings page, an overview view.                                                                                                                                                                                                                                                                                              |

## 16. Complete examples

Each block below is a file of a working plugin: the info string names the plugin
(`example=<id>`) and the file (`file=<path>`). Copy the files into `<plugins dir>/<id>/`.
`packages/engine/src/modules/plugins/guide.test.ts` extracts these blocks, validates, approves,
loads, type-checks and runs them.

### 16.1 Connector: an external list as tasks (secret, settings, job)

`tracker` reads a JSON feed per project (an array of `{ id, title, body?, url? }`) every
`intervalMinutes` with a bearer token and imports each item as a `core/refine` task. A title
changed at the source updates the task. Needs approval (server).

```json example=tracker file=fctry-plugin.json
{
  "schema": 1,
  "id": "tracker",
  "name": "Tracker connector",
  "version": "0.1.0",
  "description": "Brings the open items of a JSON feed into each project as Refine tasks",
  "server": "server.mjs",
  "settings": [
    {
      "key": "feedUrl",
      "type": "string",
      "label": "Feed URL",
      "help": "Answers a JSON array of items with id, title, body and url. Empty: this project is not synced.",
      "scope": "project"
    },
    {
      "key": "token",
      "type": "secret",
      "label": "API token",
      "help": "Sent as a bearer token. Leave it empty for a public feed."
    },
    {
      "key": "intervalMinutes",
      "type": "number",
      "label": "Minutes between syncs",
      "help": "0 turns the automatic sync off.",
      "default": 15,
      "min": 0,
      "max": 1440,
      "integer": true
    }
  ],
  "buttons": [
    {
      "command": "tracker.sync-now",
      "title": "Sync now",
      "help": "Reads every project's feed at once, whatever the interval."
    }
  ]
}
```

```js example=tracker file=server.mjs
// @ts-check
/** @import { PluginJobContext, PluginServerApi, Project } from "@fctry/plugin-sdk" */

/**
 * @typedef {{ id: string | number, title: string, body?: string, url?: string }} Item
 * @typedef {{ id: string, existed: boolean }} Created
 * @typedef {{ task: string, title: string }} Known
 */

const SOURCE = "tracker";

/** @param {PluginServerApi} fctry */
export default function register(fctry) {
  const { z } = fctry;

  /**
   * Imports one project's feed; answers how many tasks it created.
   * @param {Project} project
   * @param {AbortSignal} signal
   */
  async function syncProject(project, signal) {
    const { feedUrl, token } = fctry.settings.get(project.id);
    if (typeof feedUrl !== "string") return 0;
    const response = await fetch(feedUrl, {
      signal,
      headers: typeof token === "string" ? { authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) {
      throw new Error(`${project.id}: the feed answered ${String(response.status)}`);
    }
    const items = /** @type {Item[]} */ (await response.json());
    // The whole list every time: fctry skips an item whose ticket source and externalId
    // already belong to a task of the project (existed: true).
    const created = /** @type {Created[]} */ (
      await fctry.call("task.import", {
        project: project.id,
        tasks: items.map((item) => ({
          process: "core/refine",
          title: item.title,
          ticket: {
            source: SOURCE,
            externalId: String(item.id),
            url: item.url,
            title: item.title,
            body: item.body ?? "",
          },
        })),
      })
    );
    let count = 0;
    for (const [index, item] of items.entries()) {
      const entry = created[index];
      if (entry === undefined) continue;
      const key = `item:${project.id}:${String(item.id)}`;
      const known = /** @type {Known | undefined} */ (fctry.kv.get(key));
      if (!entry.existed) count += 1;
      else if (known !== undefined && known.title !== item.title) {
        await fctry.call("task.update", { id: entry.id, title: item.title });
        await fctry.call("task.note", {
          id: entry.id,
          text: `Renamed at the source: ${item.title}`,
        });
      }
      fctry.kv.set(key, { task: entry.id, title: item.title });
    }
    return count;
  }

  /** @param {PluginJobContext} ctx */
  async function sync({ signal }) {
    let created = 0;
    for (const project of /** @type {Project[]} */ (await fctry.call("project.list", {}))) {
      created += await syncProject(project, signal);
    }
    fctry.kv.set("lastSync", { at: new Date().toISOString(), created });
  }

  function schedule() {
    const minutes = fctry.settings.get().intervalMinutes;
    fctry.jobs.register("sync", { everyMinutes: typeof minutes === "number" ? minutes : 0 }, sync);
  }
  schedule();
  fctry.settings.onChange(({ keys }) => {
    if (keys.includes("intervalMinutes")) schedule();
  });

  fctry.commands.register({
    name: "tracker.status",
    description: "Show when the tracker feeds were last synced and how many tasks that created.",
    input: z.strictObject({}),
    mcp: true,
    handler: () => fctry.kv.get("lastSync") ?? null,
  });

  // The button `Sync now` on the plugin's settings page: its `message` shows under the button.
  fctry.commands.register({
    name: "tracker.sync-now",
    description: "Sync every project's feed now.",
    input: z.strictObject({}),
    human: true,
    handler: async () => {
      const job = await fctry.jobs.run("sync");
      return {
        message: job.lastError === null ? "Synced." : `The sync failed: ${job.lastError}`,
      };
    },
  });
}
```

The human then sets `feedUrl` per project and `token` on the plugin's settings page under
Settings, Plugins (or `fctry plugin configure tracker --project <id> --values '{"feedUrl": "https://..."}'` and
`fctry plugin configure tracker --values '{"token": "..."}'`) and runs it once with Sync now on
the same page or `fctry plugin run tracker sync`. Agents read the outcome with the MCP tool `tracker_status`.

### 16.2 Gate checks: a shell check and a JavaScript check

`protect` adds two checks to every gate run: `protect:private-keys` (shell, from the manifest)
fails when a file holds a private key; `protect:protected-paths` (JavaScript) fails when the
change touches a path the project protects. Needs approval (gate checks, server).

```json example=protect file=fctry-plugin.json
{
  "schema": 1,
  "id": "protect",
  "name": "Protected paths",
  "version": "0.1.0",
  "description": "Fails the gate when a change adds a private key or touches a protected path",
  "server": "server.mjs",
  "gateChecks": [
    {
      "id": "private-keys",
      "run": "! git grep --untracked -I -l -E 'BEGIN ([A-Z]+ )?PRIVATE KEY' -- .",
      "fix": "Remove the private key from the change and replace it."
    }
  ],
  "settings": [
    {
      "key": "paths",
      "type": "string",
      "label": "Protected paths",
      "help": "Path prefixes separated by commas, like migrations/, .github/",
      "scope": "project",
      "default": ".github/"
    }
  ]
}
```

```js example=protect file=server.mjs
// @ts-check
/** @import { PluginServerApi } from "@fctry/plugin-sdk" */

/** @param {PluginServerApi} fctry */
export default function register(fctry) {
  fctry.gate.register({
    id: "protected-paths",
    async run({ project, changedFiles }) {
      const { paths } = fctry.settings.get(project.id);
      const prefixes = (typeof paths === "string" ? paths : "")
        .split(",")
        .map((prefix) => prefix.trim())
        .filter((prefix) => prefix !== "");
      if (prefixes.length === 0) {
        return { status: "skip", lines: ["No protected paths are set for this project."] };
      }
      const touched = changedFiles.filter((file) =>
        prefixes.some((prefix) => file.startsWith(prefix)),
      );
      if (touched.length === 0) return { status: "pass", lines: [] };
      return {
        status: "fail",
        lines: touched.map((file) => `${file} is protected`),
        fix: "Leave the protected paths alone, or ask the human to change them.",
      };
    },
  });
}
```

### 16.3 View with a form

`capture` adds the page Capture to the sidebar: a form that creates a task in the selected
project and lists the last captured ones. Needs approval (server, ui).

```json example=capture file=fctry-plugin.json
{
  "schema": 1,
  "id": "capture",
  "name": "Capture",
  "version": "0.1.0",
  "description": "A form that turns a thought into a Refine or Build task of the selected project",
  "server": "server.mjs",
  "ui": "ui.mjs",
  "views": [{ "id": "new", "title": "Capture", "element": "fctry-capture-form" }]
}
```

```js example=capture file=server.mjs
// @ts-check
/** @import { PluginServerApi } from "@fctry/plugin-sdk" */

/** @typedef {{ id: string, title: string, project: string, area: string }} Captured */

/** @param {PluginServerApi} fctry */
export default function register(fctry) {
  const { z } = fctry;
  const recent = () => /** @type {Captured[]} */ (fctry.kv.get("recent") ?? []);

  fctry.commands.register({
    name: "capture.add",
    description: "Create a task from the capture form.",
    input: z.strictObject({
      project: z.string(),
      title: z.string().trim().min(1, "Give the task a title."),
      body: z.string(),
      area: z.enum(["refine", "build"]),
      urgent: z.boolean(),
    }),
    human: true,
    async handler(input) {
      const created = /** @type {{ id: string, existed: boolean }} */ (
        await fctry.call("task.create", {
          project: input.project,
          process: `core/${input.area}`,
          title: input.title,
          ticket: { source: "capture", title: input.title, body: input.body },
          priority: input.urgent ? 1 : 2,
        })
      );
      const entry = {
        id: created.id,
        title: input.title,
        project: input.project,
        area: input.area,
      };
      fctry.kv.set("recent", [entry, ...recent()].slice(0, 10));
      return entry;
    },
  });

  fctry.commands.register({
    name: "capture.recent",
    description: "List the last ten captured tasks, newest first.",
    input: z.strictObject({}),
    handler: () => recent(),
  });
}
```

```js example=capture file=ui.mjs
// @ts-check
/** @import { PluginUiHost, Project } from "@fctry/plugin-sdk" */

const TAG = "fctry-capture-form";

/** @typedef {{ id: string, title: string, project: string, area: string }} Captured */

class CaptureForm extends HTMLElement {
  /** @type {PluginUiHost | null} */
  #fctry = null;
  /** @type {Project | null} */
  #project = null;
  /** @type {(() => void) | null} */
  #stop = null;
  #body = document.createElement("div");

  constructor() {
    super();
    this.attachShadow({ mode: "open" }).append(this.#body);
  }

  /** @param {PluginUiHost} value */
  set fctry(value) {
    const first = this.#fctry === null;
    this.#fctry = value;
    if (this.shadowRoot !== null) this.shadowRoot.adoptedStyleSheets = [value.styles];
    if (first) {
      this.#stop = value.on("task.created", () => void this.#render());
      void this.#render();
    }
  }

  /** @param {Project | null} value */
  set project(value) {
    this.#project = value;
    void this.#render();
  }

  disconnectedCallback() {
    this.#stop?.();
    this.#stop = null;
  }

  async #render() {
    const fctry = this.#fctry;
    if (fctry === null) return;
    const { el } = fctry;
    const project = this.#project;
    if (project === null) {
      this.#body.replaceChildren(
        el("p", {
          className: "meta",
          textContent: "Pick a project in the sidebar to capture a task.",
        }),
      );
      return;
    }
    const title = el("input", { className: "control", id: "title", name: "title", required: true });
    const body = el("textarea", { className: "control", id: "body", name: "body", rows: 5 });
    const area = el(
      "select",
      { className: "control", id: "area", name: "area" },
      el("option", { value: "refine", textContent: "Refine first" }),
      el("option", { value: "build", textContent: "Build right away" }),
    );
    const urgent = el("input", { type: "checkbox", id: "urgent", name: "urgent" });
    const error = el("p", { className: "error", role: "alert", hidden: true });
    const submit = el("button", {
      className: "button",
      type: "submit",
      textContent: "Create task",
    });
    const form = el(
      "form",
      { style: "display: grid; gap: 1.25rem; max-width: 36rem" },
      el(
        "div",
        { className: "field" },
        el("label", { className: "label", for: "title" }, "Title"),
        title,
      ),
      el(
        "div",
        { className: "field" },
        el("label", { className: "label", for: "body" }, "Details"),
        body,
        el("p", { className: "meta", textContent: "Markdown. Becomes the ticket of the task." }),
      ),
      el(
        "div",
        { className: "field" },
        el("label", { className: "label", for: "area" }, "Start in"),
        el("span", { className: "select" }, area),
      ),
      el(
        "div",
        { className: "check" },
        urgent,
        el("label", { for: "urgent" }, "Urgent"),
        el("p", { className: "meta", textContent: "Priority 1 instead of 2." }),
      ),
      error,
      el("div", null, submit),
    );
    form.onsubmit = async (event) => {
      event.preventDefault();
      submit.disabled = true;
      error.hidden = true;
      try {
        const created = /** @type {Captured} */ (
          await fctry.rpc("capture.add", {
            project: project.id,
            title: title.value,
            body: body.value,
            area: area.value,
            urgent: urgent.checked,
          })
        );
        fctry.navigate(`/${created.area}/${created.id}`);
      } catch (failure) {
        error.textContent = fctry.errorText(failure);
        error.hidden = false;
        submit.disabled = false;
      }
    };
    this.#body.replaceChildren(form, await this.#recent(fctry, project));
  }

  /**
   * @param {PluginUiHost} fctry
   * @param {Project} project
   */
  async #recent(fctry, project) {
    const { el } = fctry;
    const list = /** @type {Captured[]} */ (await fctry.rpc("capture.recent", {})).filter(
      (entry) => entry.project === project.id,
    );
    if (list.length === 0)
      return el("p", { className: "meta", textContent: "Nothing captured yet." });
    return el(
      "dl",
      { className: "kv", style: "margin-top: 2rem" },
      ...list.map((entry) =>
        el(
          "div",
          null,
          el("dt", { className: "mono", textContent: entry.id }),
          el(
            "dd",
            null,
            el("button", {
              className: "button",
              "data-variant": "text",
              textContent: entry.title,
              onclick: () => fctry.navigate(`/${entry.area}/${entry.id}`),
            }),
          ),
        ),
      ),
    );
  }
}

if (customElements.get(TAG) === undefined) customElements.define(TAG, CaptureForm);
```

### 16.4 Process, stage skill, patch, guard, action, launcher, hook

`security` adds the process `security/security` with its stage skill, inserts an Audit stage
into `core/build` held by the guard `security:audit-clean`, and adds an action, a launcher and a
hook. Needs approval (patches, server, actions, launchers, hooks).

```json example=security file=fctry-plugin.json
{
  "schema": 1,
  "id": "security",
  "name": "Security",
  "version": "0.1.0",
  "description": "A process for security advisories and an audit stage in Build",
  "processes": ["processes/security.json"],
  "server": "server.mjs",
  "patches": [
    {
      "process": "core/build",
      "insertStages": [
        {
          "after": "validating",
          "stage": {
            "id": "audit",
            "title": "Audit",
            "card": "gates",
            "skill": null,
            "driver": "system"
          },
          "guards": ["security:audit-clean"]
        }
      ]
    }
  ],
  "actions": [
    {
      "id": "open-branch",
      "title": "Show the branch",
      "appliesTo": { "process": "security/security", "stages": ["fixing", "validating"] },
      "run": "git log --oneline -5 {task.branch}",
      "via": "daemon"
    }
  ],
  "launchers": [
    {
      "id": "fix",
      "title": "Fix this advisory",
      "prompt": "Work fctry task {task.id} ({task.title}) in {task.worktree}. Read skill://security/fix/SKILL.md first."
    }
  ],
  "hooks": [{ "on": "task.needs_human", "run": "logger -t fctry-security" }]
}
```

```json example=security file=processes/security.json
{
  "schema": 1,
  "id": "security",
  "kind": "maintain",
  "title": "Security",
  "idPrefix": "S",
  "worktree": "branch",
  "limits": { "maxFixRounds": 2, "maxRedRounds": 3 },
  "detailTabs": ["ticket", "changes", "gates", "activity"],
  "stages": [
    { "id": "inbox", "title": "Inbox", "card": "ticket", "skill": null, "driver": "human" },
    {
      "id": "fixing",
      "title": "Fixing",
      "card": "working",
      "skill": "security/fix",
      "driver": "agent"
    },
    {
      "id": "validating",
      "title": "Validating",
      "card": "gates",
      "skill": null,
      "driver": "system"
    },
    { "id": "done", "title": "Done", "card": "done", "skill": null, "terminal": true }
  ],
  "transitions": [
    { "from": "inbox", "to": "fixing", "guards": [] },
    { "from": "fixing", "to": "validating", "guards": ["worktree.present"] },
    { "from": "validating", "to": "done", "guards": ["gate.green"] },
    { "from": "validating", "to": "fixing", "guards": [] }
  ]
}
```

```markdown example=security file=skills/fix/SKILL.md
---
name: fix
description: Fix a security advisory in a fctry task. Use when a task of security/security is in its fixing stage.
---

# Fix a security advisory

1. Read the brief `task_start` or `task_continue` returned: the ticket names the advisory.
2. In `brief.task.worktree.path`, update or patch the affected dependency or code.
3. Call `task_advance`. When the gate fails, read `gate_get`, fix, and advance again.

Stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.
```

```js example=security file=server.mjs
// @ts-check
/** @import { PluginServerApi } from "@fctry/plugin-sdk" */

/** @param {PluginServerApi} fctry */
export default function register(fctry) {
  fctry.guards.register("audit-clean", (ctx) =>
    ctx.gate?.green === true
      ? { ok: true }
      : { ok: false, reason: "The audit has not passed: the latest gate run is not green." },
  );
}
```
