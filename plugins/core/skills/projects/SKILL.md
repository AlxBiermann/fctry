---
name: projects
description: List, add and remove the repositories fctry works on. Use when the user runs /fctry:projects or asks to register a repository with the factory or to remove one.
---

# Manage fctry projects

Arguments: `<sub-command> [arguments]`. Without a sub-command, run `list`.

| Sub-command   | What to do                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list`        | Call `project_list`. Show one line per project: name, id, `repoPath`, `defaultBranch`, harness, and the open task counts from `taskCounts` (`active`, `paused`, `needs_human`).                                                                                                                                                                                                                                |
| `add <path>`  | Resolve `path` to an absolute path (default: the current directory). Call `project_add` with `path`, plus `id`, `name`, `defaultBranch` or `harness` only when the user gave them; the id defaults to the directory name as a slug and the default branch to the repository's. Report the project id, and whether `<path>/.fctry/gate.json` exists: without it the gate runs only the built-in `proofs` check. |
| `remove <id>` | Confirm with the user, then call `project_remove` with `id`. fctry deletes its own records only and never touches the repository.                                                                                                                                                                                                                                                                              |

When `project_remove` answers `conflict` with `Project has <n> open tasks. Cancel them first.`, report it as it is: tasks are cancelled by a human on their detail page or with `fctry task cancel <id>`.
