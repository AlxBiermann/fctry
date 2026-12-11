---
name: projects
description: List, add and remove the repositories fctry works on. Use when the user runs /fctry:projects or asks to register a repository with the factory or to remove one.
---

# Manage fctry projects

Arguments: `<sub-command> [arguments]`. Without a sub-command, run `list`.

| Sub-command   | What to do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `list`        | Call `project_list`. Show one line per project: name, id, `repoPath`, `defaultBranch`, harness, and the open task counts from `taskCounts` (`active`, `paused`, `needs_human`).                                                                                                                                                                                                                                                                                                                                                      |
| `add <path>`  | Resolve `path` to an absolute path (default: the current directory). Call `project_add` with `path`, plus `id`, `name`, `defaultBranch` or `harness` only when the user gave them; the id defaults to the directory name as a slug and the default branch to the repository's. Report the project id, and whether `<path>/.fctry/gate.json` exists: without it the gate runs only the built-in `proofs` check, so offer to set it up by reading `skill://core/gate/SKILL.md` with `skill_read` and following it for the new project. |
| `remove <id>` | Removing a project is a human's step; there is no tool for it. Tell the user to run `fctry project remove <id>` in their own terminal or to remove it on the Projects page. fctry deletes its own records only and never touches the repository.                                                                                                                                                                                                                                                                                     |

The removal is refused while the project has open tasks (`Project has <n> open tasks. Cancel them first.`): a human cancels them on their detail page or with `fctry task cancel <id>` first.

A human's step stays the human's: tell the user what to run or where to click, and never retry it another way (the `fctry` CLI from your shell, curl, another tool): fctry counts those calls as an agent's too.
