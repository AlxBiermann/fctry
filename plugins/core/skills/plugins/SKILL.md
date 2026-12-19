---
name: plugins
description: List, create, add, change, enable, disable, remove and run fctry plugins. Use when the user runs /fctry:plugins or asks to install, write or manage a factory plugin.
---

# Manage fctry plugins

Usage: `[<sub-command> [arguments]] [instructions...]`. Without a sub-command, run `list`.

Take only the named arguments from the request. Use the rest, including further lines, to filter the list, set the requested scope or carry out the requested change. For `create` and `change`, pass the complete description and constraints to the create-plugin skill verbatim. Keep the confirmations and approval rules below.

| Sub-command                    | What to do                                                                                                                                                                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `list`                         | Call `plugin_list`. Show one line per plugin: name, id, scope, version, state (`needs_approval` as `needs approval`, `error` with its message).                                                                                                                    |
| `create <what it should do>`   | Read `skill://core/create-plugin/SKILL.md` with `skill_read` and follow it to build a plugin that does what the user described. Ask only what the guide cannot answer (which project, which external service).                                                     |
| `add <path>`                   | Call `plugin_validate` with `path`. With problems, show each as `<path>: <message>` and stop. Otherwise call `plugin_add` with `path` (and `scope: "project"`, `project` when the user wants it for one project only). The plugin starts disabled; offer `enable`. |
| `change <id>`                  | Call `plugin_get` with `id` to learn its directory (`path`) and files. Read `skill://core/create-plugin/SKILL.md` with `skill_read` and follow it to make the change, then call `plugin_validate` until it returns `ok: true`, then `plugin_reload` with `id`.     |
| `remove <id>`                  | Confirm with the user, then call `plugin_remove` with `id`. The built-in `core` plugin cannot be removed.                                                                                                                                                          |
| `enable <id>`                  | Call `plugin_enable` with `id`.                                                                                                                                                                                                                                    |
| `disable <id>`                 | Call `plugin_disable` with `id`.                                                                                                                                                                                                                                   |
| `run <plugin> <action> [task]` | Plugin actions run only for a human; there is no tool for them. Tell the user to click the action on the task's page or to run `fctry plugin action <plugin> <action> <task>` in their own terminal.                                                               |

To write a new plugin, use `create` above.

## Refusals

- `plugin_enable` answers `forbidden_actor` with `This plugin runs code or shell commands, or changes a process. A human approves it on the Plugins page.`: tell the user exactly that and give the page, `/plugins/<id>`. Never work around it: never retry it another way (the `fctry` CLI from your shell, curl, another tool): fctry counts those calls as an agent's too.
- Any other error: show `<code>: <message>` and every reason line.
