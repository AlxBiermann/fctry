# Review checklist

Each item is a question about the diff. A "yes" to a risk question, or a "no" to a safeguard question, is a finding: cite file and line, and name the fix. Answer every item; most diffs clear most items in a sentence.

## Trust boundary

1. Does any decision (a guard, a gate verdict, a merge, a permission) read its policy or its code from the branch under review where the base branch is required? In this repository's gate: does the diff edit `.fctry/gate.json` or any other file that decides how the change itself is judged?
2. Does the diff add or change a file that a tool discovers or that defines the runtime: lint, format or editor config, `.npmrc`, `.nvmrc`, `package.json` scripts, lock files, CI workflows, `.mcp.json`, `AGENTS.md`, `CLAUDE.md`, skills? Does any new path differ only by case from an existing one?
3. Do changes to agent instructions, skills or docs add instructions to run commands or fetch URLs, or relax a rule?
4. Does untrusted text (ticket bodies, PR titles, branch names, file names, user input) reach a shell, SQL, HTML or a file path other than as a quoted argument value? Can a path built from it leave its root directory?
5. Are secrets kept out of logs, transcripts, error messages, artifacts and commits?

## State and idempotence

6. Is every state set before a verdict (status, flag, record, comment, file) undone or reconciled on every later failure path? Is a rerun after a partial failure safe?
7. Do writes that belong together happen in one transaction, and does an event or notification describe only state that was committed?
8. Can two concurrent callers (two sessions, a retry, a timer) interleave so that a check and its action see different state?
9. Does a new skip or bypass condition key on an environment variable, a branch name or a file that the agent being judged can set?

## Validators and tests

10. Does every new check, guard or command fail when it did nothing, and fail closed on input it does not recognise?
11. Does every changed validator have one rejecting test per constraint, and does each error message name what is wrong and how to fix it?
12. Is new decision logic a pure function with tests, rather than buried between IO calls? Do the tests use the real artifact or schema rather than a private copy?
13. Would each new test fail on a plausible bug, or does it only echo its own fixture, assert wiring, or check source text?
14. Does each proof criterion's command assert its claim (exit code and output), free of colour, TTY, clock, network and shared temp directories, and without touching tracked files?

## Process output

15. Is output of another process parsed from stdout only, with a guarded parse, a normalised environment (`NO_COLOR`, `CI`), and a clear refusal with the next step when it does not parse?
16. Are timeouts set on every spawned process and network call, and are children killed when the caller stops?

## Boundaries

17. Is a policy value (a path, a branch name, a limit, a literal shown to the user) hard-coded in a second place instead of imported from where it is defined?
18. Does every new export have an importer, and does the change leave dead code, stale comments or aliases behind?
19. Does the change respect the package boundaries the project declares (what may import what), and does a new boundary come with the rule that enforces it?
20. Does the diff stay inside the spec's `## Scope`, and does it meet every line of `## Goal`?
