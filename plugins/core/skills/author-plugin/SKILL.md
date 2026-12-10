---
name: author-plugin
description: Write or change a fctry plugin (skills, processes, process patches, gate checks, actions, launchers, hooks, server code, UI elements) and validate it. Use when asked to create, extend or fix a fctry plugin.
---

# Author a fctry plugin

## The loop

1. New plugin: `plugin_scaffold` with `id` (kebab-case, starting with a letter), `scope` (`global`, or `project` with `project`) and `with`: any of `skill`, `process`, `server`, `ui`. It returns `path` and `files`: a working skeleton. Existing plugin: `plugin_get` with `id` gives its `path`, manifest and files.
2. Edit the files under `path`.
3. `plugin_validate` with `path`. Fix every problem (`path` and `message` each) and validate again until it returns `ok: true`.
4. A new directory outside the plugin locations: `plugin_add` with `path`. Then `plugin_enable` with `id`, or `plugin_reload` with `id` after changing an enabled plugin.
5. Check the result: `plugin_get` with `id` (state `enabled`, no `error`), `skill_list` for its skills.

## Layout

```
<plugin>/
  fctry-plugin.json      manifest
  skills/<name>/SKILL.md one directory per skill
  processes/<id>.json    process definitions
  server.mjs             optional, runs inside the daemon
  ui.mjs                 optional, browser ES module
```

Locations: global plugins in `~/.fctry/plugins/<id>/` or any directory registered with `plugin_add`; project plugins in `<repo>/.fctry/plugins/<id>/`, which apply to that project's tasks only. Plugins shipped with fctry (`github`) lie beside the built-in `core` plugin and are global. The directory name equals the plugin id. Never use symlinks: a symlinked skill is dropped.

## Manifest `fctry-plugin.json`

Strict JSON: unknown keys are errors. Required: `schema` (`1`), `id`, `name`, `version`. Optional:

| Key               | Shape                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `description`     | one sentence                                                                                                              |
| `minFctryVersion` | for example `"0.1.0"`                                                                                                     |
| `processes`       | paths of process files, `["processes/security.json"]`                                                                     |
| `patches`         | changes to other processes, see below                                                                                     |
| `gateChecks`      | `[{id, run, fix?, files?}]`, run in the task's worktree; ids become `<pluginId>:<id>`                                     |
| `actions`         | `[{id, title, appliesTo: {process, stages?}, run, via: "daemon", "herdr" or "command", confirm?, onSuccess?: {prState}}]` |
| `launchers`       | `[{id, title, harness?, prompt}]`                                                                                         |
| `hooks`           | `[{on: <event type or *>, run}]`, run in the plugin directory with the event JSON on stdin, env `FCTRY_URL`, 30 s timeout |
| `server`          | `"server.mjs"`                                                                                                            |
| `ui`              | `"ui.mjs"`                                                                                                                |
| `cards`           | `{<card name>: <element tag>}`                                                                                            |
| `views`           | `[{id, title, element}]`, shown at `/views/<pluginId>/<viewId>` and in the sidebar                                        |
| `tabs`            | `[{id, title, element, processes?}]`, extra tabs on the task detail page                                                  |
| `entrySkill`      | `true`: the skill named like the plugin becomes `/fctry:<id>` and an MCP prompt after `fctry skills install`              |

Ids are kebab-case (`a-z`, `0-9`, `-`). Element tags start with `fctry-<pluginId>-`. Globs in `files` allow only `*`, `?` and `**`.

Templates in action `run` and launcher `prompt`: `{task.id}`, `{task.title}`, `{task.branch}`, `{task.worktree}`, `{project.id}`, `{project.repoPath}`, `{pr.number}`, `{pr.url}`. Values are shell-quoted when inserted into `run`; an unresolved placeholder refuses the action. Actions run only when a human clicks them or calls `plugin action`.

An action's `via` says where `run` runs: `daemon` is a shell in the task's worktree (else the repository), `herdr` a herdr terminal. With `command`, `run` names a command your `server.mjs` registers (`<pluginId>.<verb>`): it is called with `{id: <task id>}` as the human who clicked and returns `{ok: true, lines?}` or `{ok: false, message, lines?}`, where `message` is the one sentence shown as the error. Such an action is offered only while the command is registered, so `commands.register` and `commands.unregister` switch it on and off.

## Processes `processes/<id>.json`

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
      "skill": "core/validate",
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

- A process is addressed as `<pluginId>/<id>`. `kind` is `review`, `refine`, `build`, `maintain` or a kind of your own; it decides the area. `idPrefix` is 1 to 3 uppercase letters, unique among processes.
- `worktree`: `branch` (a new branch from the default branch), `detached` (the default branch, detached; the skill checks out what it needs) or `none`.
- Every stage that is not `terminal` has a `driver`: `human`, `agent` or `system` (a `system` stage runs the gate on entry). `role: "reviewer"` marks a stage worked by an independent reviewer session.
- `card`: `ready`, `working`, `gates`, `findings`, `pr`, `done`, `ticket`, `grill`, `spec`, `bump`, or a card named in your manifest's `cards`.
- `skill`: `<pluginId>/<skillName>` of an existing skill, or `null`.
- `detailTabs`: from `ticket`, `decisions`, `spec`, `changes`, `gates`, `proofs`, `review`, `activity`.
- Transitions are tried in file order when an agent advances without naming the target: put the forward transition first.
- Built-in guards: `spec.valid`, `spec.frozen`, `worktree.present`, `gate.green`, `proofs.complete`, `review.submitted`, `review.approved`, `feedback.open`, `feedback.none`, `pr.open`, `pr.merged`, `actor.human`, `correction.ruled`. Plugin guards are `<pluginId>:<id>`.

## Patches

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

Patches apply in the order plugins were enabled. `insertStages` splits the transition leaving `after`: `after` to the new stage keeps the original guards; the new stage to the original target gets the patch's `guards`. A patch naming an unknown process, stage or guard puts the plugin in state `error`.

## Skills `skills/<name>/SKILL.md`

Frontmatter with `name` (equal to the directory name) and `description` (what it does and when to use it), then the instructions. A skill is read as `skill://<pluginId>/<name>/SKILL.md`; other files in its directory are readable the same way. Name tools by their MCP names (`task_advance`, `gate_get`) and their input fields. A stage skill ends with the line: stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.

## Server module `server.mjs`

Default export `(fctry) => void | Promise<void>`, called once at load:

```js
export default function (fctry) {
  fctry.guards.register("audit-clean", async (ctx) =>
    ctx.gate?.green ? { ok: true } : { ok: false, reason: "The audit has not passed." },
  );
  fctry.gate.register({
    id: "licenses",
    async run(ctx) {
      return { status: "pass", lines: [] };
    },
  });
  fctry.commands.register({
    name: "myplugin.recount",
    description: "Recount advisories.",
    input: fctry.z.strictObject({}),
    mcp: true,
    handler: async (input, { actor }) => ({ ok: true }),
  });
  fctry.on("task.needs_human", async (event) => fctry.log("escalated", event.taskId));
}
```

The API (`PluginServerApi`):

- `z`: zod v4. `plugin`: `{id, version, dir}`. `log(message, detail?)`.
- `guards.register(id, fn)`: `fn(ctx)` returns `{ok: true}` or `{ok: false, reason}` (one sentence, shown verbatim). `ctx` holds `task`, `project`, `process`, `transition`, `actor`, `spec`, `criteria`, `changeKey`, `gate`, `proofs`, `reviews`, `feedback`, `correctionRule`. The guard is named `<pluginId>:<id>`. A guard that throws or takes over 5 s fails closed.
- `gate.register({id, run(ctx)})`: `ctx` holds `task`, `project`, `cwd`, `changeKey`, `changedFiles`, `env`, `signal` (aborted at the gate budget). Returns `{status: "pass" | "fail" | "skip", lines, fix?}`. A throw is a `fail`.
- `commands.register({name, description, input, mcp?, human?, handler})`: `name` must be `<pluginId>.<verb>`. `human: true` refuses every actor but a human with `forbidden_actor`. `commands.unregister(name)` drops it again.
- `on(type | "*", fn)`: runs after the event's transaction; errors are recorded, never block.
- `onUnload(fn)`: runs when the plugin is disabled, reloaded or removed and when the daemon stops. A timer or connection the module opens must end here; nothing else stops it.
- `kv`: `get`, `set`, `delete`, `list(prefix?)`, persistent per plugin.
- `call(command, input)`: runs a registry command as actor `plugin:<id>`.
- `home`: the fctry home directory (`~/.fctry`); keep the plugin's own files below it.
- `error(code, message)`: an error to `throw` from a command, with `code` one of `invalid_input`, `not_found`, `conflict`. Throw it for a refusal the caller can act on; any other throw is `internal` and is recorded as an error.
- `brief.register(fn)`: `fn({task, project, role})` runs for every `task_start` and `task_continue` and returns one instruction for the agent or `null`; it becomes an entry of `brief.notes`. A function that throws or takes over 2 s is recorded as an error and its note is left out.

A throw while loading puts the plugin in state `error` and leaves the daemon running. `plugin_reload` drops every registration and imports again.

## UI module `ui.mjs`

A browser ES module that defines custom elements whose tags start with `fctry-<pluginId>-` and are named in `cards`, `views` or `tabs`. The host sets these properties, and sets them again on every change:

- `task`: the `task_get` result (cards and tabs);
- `project`: the project (views);
- `fctry`: `{rpc(name, input), navigate(path), theme, styles}`; `theme` is `paper` or `ink`; `styles` is a `CSSStyleSheet` with the classes `lamp`, `verdict`, `kv`, `panel`, `button` for `shadowRoot.adoptedStyleSheets`.

The design tokens (`--bg`, `--surface`, `--text`, `--go`, `--hold`, ...) inherit into shadow roots: use them, never raw colours. Green means proven, approved or merged; red means failed or held; neither is decoration. An element not defined within 3 s renders a fallback.

## Trust and approval

A plugin whose manifest has `server`, `ui`, `hooks` or `patches` runs code in the daemon or changes a process. Only a human can approve it, with `Approve and enable` on its Plugins page; `plugin_enable` from an agent answers `forbidden_actor`. Tell the user to approve it at `/plugins/<id>`. Any change to `fctry-plugin.json`, `server.mjs` or `ui.mjs` resets the approval. Plugins with only skills, processes, gate checks, actions and launchers can be enabled by an agent.
