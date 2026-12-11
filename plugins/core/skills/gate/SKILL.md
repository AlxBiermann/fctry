---
name: gate
description: Set up, extend or repair the gate of a fctry project, the checks in .fctry/gate.json every task must pass, from the commands the repository already runs. Use when the user runs /fctry:gate, has just added a project, or asks to create, change or check a project's gate.
---

# Set up a project's gate

Arguments: `[<project id>]`. Without an id, use the project whose repository holds the current directory.

The gate runs the checks of `<repoPath>/.fctry/gate.json` on a task's worktree before review. Without the file only plugin checks and the built-in `proofs` run, so a task passes the gate with broken tests. Write the file from what the repository already runs; never add a check for a tool the project does not use.

Only a user's request brings you here: a task's worker never changes the gate, and the build and fix skills forbid it.

## 1. Find the project

1. Call `project_list`. With an id, take that project; without, the project whose `repoPath` is the current directory or one of its parents.
2. No project matches: ask whether to add the current repository. On yes, call `project_add` with its absolute path; otherwise stop.
3. Keep the project's `id`, `repoPath` and `defaultBranch`.

## 2. Read the current gate

Call `gate_config` with `project`. It reads the file from the main checkout, as the gate does.

- `exists` is false: continue with section 3.
- `problems` is not empty: the file does not parse, and every gate run is red with the single check `gate-config`. Show each problem, keep the checks that are right, and repair the rest in sections 3 to 6.
- `config` holds the checks: show each with `id`, `run` and `files`, and ask the user whether to add missing checks or change named ones. Never drop or loosen a check without the user's yes: a weaker gate lets broken work through.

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

Run the checks the way the gate will, before you write the file:

1. Add a throwaway worktree of the default branch: `git -C <repoPath> worktree add --detach <tmp> <defaultBranch>`, with `<tmp>` a new directory outside the repository.
2. Run each check in order in `<tmp>`, without the removed keys and with the gate's variables: `env -u GH_TOKEN -u GITHUB_TOKEN -u NPM_TOKEN -u SSH_AUTH_SOCK CI=1 NO_COLOR=1 FORCE_COLOR=0 FCTRY_GATE=1 sh -c '<run>'`; also unset every `_TOKEN`, `_SECRET` and `_PASSWORD` key your environment holds. Note each exit code and duration.
3. A check that fails on the default branch turns every task red for something it did not break. A wrong command (a missing install, a wrong flag): fix the command and run it again. A default branch that is really broken: leave the check out and tell the user what fails; never change the project's code here.
4. When the checks together take more than 300 seconds, set `budgetSeconds` to about twice their total, rounded up to a full minute. Otherwise leave it out; the default is 600.
5. Remove the worktree: `git -C <repoPath> worktree remove --force <tmp>`.

## 6. Write and validate

1. Show the user the file and one line per check with its duration, and wait for their yes.
2. Write `<repoPath>/.fctry/gate.json`: `"schema": 1`, then `budgetSeconds` when you set one, then `checks`; two-space indent and a final newline.
3. Call `gate_config` with `project` again. Repair the file until `problems` is empty and `config.checks` lists every check.
4. The gate reads the file as it is in the main checkout, committed or not, and a branch never changes it. Commit it so it lasts: when the main checkout is on `defaultBranch`, offer to commit only `.fctry/gate.json` with the message `Add the fctry gate`; otherwise tell the user to commit it on `defaultBranch`. Push only when asked.

Report the project id, the path of the file, every check with `id`, `run`, `files` and duration, each command left out with the reason, and whether the file is committed.

Any fctry error: show `<code>: <message>` and every reason line.
