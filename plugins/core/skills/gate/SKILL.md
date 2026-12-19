---
name: gate
description: Set up, extend or repair a project's gate in the repository or in local project settings, from the commands the repository already runs. Use when the user runs /fctry:gate, has just added a project, or asks to create, change or check a project's gate.
---

# Set up a project's gate

Usage: `[<project id>] [instructions...]`. Without an id, use the project whose repository holds the current directory.

Use `project_list` to distinguish a leading project id from free text. Apply the full request to the scope and checks. For an inspection only, report what you find without saving changes. An explicit storage choice answers the setup question, not the final approval to save.

The gate runs the project's checks on a task's worktree before review. Without a configured gate only plugin checks and the built-in `proofs` run. Never add a check for a tool the project does not use.

Only a user's request brings you here: a task's worker never changes the gate, and the build and fix skills forbid it.

## 1. Find the project

1. Call `project_list`. With an id, take that project; without, the project whose `repoPath` is the current directory or one of its parents.
2. No project matches: ask whether to add the current repository. On yes, call `project_add` with its absolute path; otherwise stop.
3. Keep the project's `id`, `repoPath` and `defaultBranch`.

## 2. Read the current gate

Call `gate_config` with `project`. It returns the effective gate. A user gate takes precedence over a repository file.

- `exists` is false: before setting up a gate, **ask where to save it** unless the user already chose. Offer **Repository** (`repo`: `.fctry/gate.json` in the main checkout, shared when committed) and **User** (`user`: local fctry project settings, only for this project, no file or commit in the repository). Wait for a choice; never infer it from the missing file.
- `exists` is true: keep the returned `scope` for edits and repairs. Do not initialize a second gate.
- `problems` is not empty: the file does not parse, and every gate run is red with the single check `gate-config`. Show each problem, keep the checks that are right, and repair the rest in sections 3 to 6.
- `config` holds the checks: show each with `id`, `run` and `files`. Ask which checks to add or change only if the request leaves that open. Never drop or loosen a check without the user's yes: a weaker gate lets broken work through.

## 3. Find the candidates

Read in `repoPath`:

1. The CI workflows (`.github/workflows/*.yml`, `.gitlab-ci.yml`, `.circleci/config.yml`). The commands CI runs on every change are the best candidates.
2. The manifests below and the scripts they define.
3. What `AGENTS.md`, `CONTRIBUTING.md` or the README say about verifying a change.

| The repository holds                   | Candidates                                                                                                                                                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package.json`                         | Its scripts for format check, lint, type check and tests (`format:check`, `lint`, `typecheck` or `check`, `test`), run with the package manager of the lockfile: `pnpm-lock.yaml` pnpm, `yarn.lock` yarn, `bun.lock` or `bun.lockb` bun, otherwise `npm run`. |
| `Cargo.toml`                           | `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`.                                                                                                                                                                               |
| `pyproject.toml`                       | The tools it configures: `ruff format --check .`, `ruff check .`, `mypy` or `pyright`, `pytest`; through `uv run` or `poetry run` when the project uses either.                                                                                               |
| `go.mod`                               | `test -z "$(gofmt -l .)"`, `go vet ./...`, `go test ./...`.                                                                                                                                                                                                   |
| `Makefile`, `justfile`, `Taskfile.yml` | Targets such as `check`, `lint` and `test` that wrap the commands above.                                                                                                                                                                                      |

- Prefer the project's own script over the raw tool: the script holds the project's flags.
- Never take a command that writes files (`format`, `lint:fix`), watches (`dev`, `test:watch`) or deploys.
- Leave out what needs a secret, an external service or a running app the command does not start itself; name it in your report.

## 4. Shape each check

| Field   | Rule                                                                                                                                                 |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`    | Kebab-case (`type-check`), unique, never `proofs` or `gate-config`. It names the check in the report.                                                |
| `run`   | A shell command; exit 0 passes.                                                                                                                      |
| `fix`   | One sentence the agent reads under a failed check: what to run or change to repair it (`Run pnpm format, then commit.`).                             |
| `files` | Optional, at least one glob with only `*`, `?` and `**` (no braces, brackets or `!`). The check is skipped when no changed file of the task matches. |

- Order the checks cheapest first: format, lint, types, tests. They run one after another.
- Give `files` only to a check that no change outside them can break, and list the config files it reads too: a formatter check gets the source globs and its config, a docs link check `docs/**`. Type checks and tests stay without `files`: a changed config or lockfile breaks them as well.
- A check runs in the task's worktree, a `git worktree` of the task branch. Ignored files (`node_modules`, `.venv`, `target`, `.env`) may be missing there. When the commands need installed dependencies, make the first check `install` and let it install from the lockfile without changing it (`pnpm install --frozen-lockfile`, `npm ci`, `uv sync --frozen`).
- A check gets the daemon's environment without `GH_TOKEN`, `GITHUB_TOKEN`, `NPM_TOKEN`, `SSH_AUTH_SOCK` and every key ending in `_TOKEN`, `_SECRET` or `_PASSWORD`, plus `CI=1`, `NO_COLOR=1`, `FORCE_COLOR=0`, `FCTRY_GATE=1` and `FCTRY_TASK=<task id>`. A command that needs a token fails there; a command that waits for input or watches files hangs until the gate's time budget runs out.

## 5. Try every check

Run the checks the way the gate will, before saving:

1. Add a throwaway worktree of the default branch: `git -C <repoPath> worktree add --detach <tmp> <defaultBranch>`, with `<tmp>` a new directory outside the repository.
2. Run each check in order in `<tmp>`, without the removed keys and with the gate's variables: `env -u GH_TOKEN -u GITHUB_TOKEN -u NPM_TOKEN -u SSH_AUTH_SOCK CI=1 NO_COLOR=1 FORCE_COLOR=0 FCTRY_GATE=1 sh -c '<run>'`; also unset every `_TOKEN`, `_SECRET` and `_PASSWORD` key your environment holds. Note each exit code and duration.
3. A check that fails on the default branch turns every task red for something it did not break. A wrong command (a missing install, a wrong flag): fix the command and run it again. A default branch that is really broken: leave the check out and tell the user what fails; never change the project's code here.
4. When the checks together take more than 300 seconds, set `budgetSeconds` to about twice their total, rounded up to a full minute. Otherwise leave it out; the default is 600.
5. Remove the worktree: `git -C <repoPath> worktree remove --force <tmp>`.

## 6. Write and validate

1. Show the chosen scope, the JSON (`"schema": 1`, optional `budgetSeconds`, then `checks`) and one line per check with its duration. Wait for the user's yes.
2. Save only in the chosen scope:
   - **Repository**: write `<repoPath>/.fctry/gate.json` with two-space indent and a final newline.
   - **User**: do not create or edit any repository file. Give the user the complete command to run in their own terminal: `fctry gate init <id> --scope user --config '<JSON>'` for a new gate, or `fctry project update <id> --settings '{"gate":<JSON>}'` to replace an existing user gate. Substitute the id and JSON, shell-quoting embedded single quotes safely. These are human-only commands. Wait for the user to save it; never run it yourself or edit the database.
3. Call `gate_config` again. Verify `exists`, the selected `scope`, no `problems` and the agreed checks. Never fall back to another scope on failure.
4. **Repository only**: when the main checkout is on `defaultBranch`, offer to commit only `.fctry/gate.json` with the message `Add the fctry gate`; otherwise tell the user to commit it on `defaultBranch`. Push only when asked.

Report the project id, scope, every check with `id`, `run`, `files` and duration, and each command left out with the reason. Only for a repository gate, include the file path and whether it is committed.

Any fctry error: show `<code>: <message>` and every reason line.
