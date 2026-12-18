---
name: fix
description: Reproduce a defect from its ticket, write a small spec whose first proof criterion is the reproduction, and fix it with the smallest change until the gate is green. Use for a fctry fix task in its fixing stage, including fix rounds after a red gate or a review.
---

# Fix

You hold the brief of a fix task in `fixing`. The ticket (`brief.task.ticket`) describes a defect: a bug report, a stack trace, a red CI job on the default branch or a security alert. There was no refine interview, so you write the spec yourself, and the first thing it proves is that the defect is real and gone.

## Rules

- Use the user's instructions and additional evidence from start or continue in the reproduction, repair and verification. Keep them through fix rounds; if they require a wider change, follow section 6.
- Work only in `brief.task.worktree.path`, on the branch `brief.task.worktree.branch`. Never touch the main checkout at `brief.task.project.repoPath` or another task's worktree.
- Reproduce before you fix. No fix without a reproduction that fails on the unchanged code.
- Make the smallest change that fixes the defect. No refactoring, renaming or clean-up beyond it; anything else you find goes into `task_note` (`id`, `text`), not into the diff.
- Never change the gate in local project settings or `.fctry/gate.json`. The gate never reads the branch's copy. Changing it is a finding in review.
- Never guess. When the defect cannot be reproduced or the fix needs a design decision, stop as in section 6.

## 1. Answer feedback first

When `brief.task.spec` is already set, this is not your first round: the spec is frozen (`brief.task.criteria`) and you must not change its proof criteria. When `brief.feedback` is not empty, this is a fix round (`brief.task.fixRound`) or the pull request got comments. Before any new work, handle every item:

- `type: "finding"` (id like `R1-F2`): fix it, then call `review_resolve` with `id` (the task), `finding` (the finding id) and `resolution`: `fixed`, `ticket:<ref>` when it becomes separate work, or `wontfix: <reason>`. Every `blocker` and `major` finding must have a resolution before the review can approve.
- `type: "feedback"`: fix it, then call `feedback_resolve` with `id` (the task) and `feedback` (the item id).

When `brief.gate` is present and not green, read `brief.gate.report`: each `✖ <id>` block lists the failing lines and a `fix:` line. Repair those first, then continue with section 5.

## 2. Reproduce

1. Read the ticket. Find what it points at: the frames of the stack trace, the failing CI job and its log, the advisory and the affected package, or the steps of the bug report.
2. Read the code involved and find the smallest input that shows the defect.
3. Write the reproduction in the worktree: preferably a test in the project's test suite that asserts the correct behaviour, otherwise a command that exits non-zero while the defect is there. For a `github-security:` ticket, use an offline check of the resolved version in the lockfile against every affected range in the ticket. Verify the approved target and files still apply. If the evidence changed or the fix needs a migration, pause with a handover instead of widening the scope.
4. Run it on the unchanged code and see it fail for the reason the ticket names, not for another one (a typo, a missing fixture). Keep the command you ran: it becomes criterion `P1`.

The reproduction must be deterministic: no network, no clock, no colour, no random order. A reproduction that fails only sometimes is not one; go to section 6.

## 3. Write the spec

Store it with `spec_set` (`id`, `markdown`), in this order:

```markdown
## Goal

<one sentence: what is broken for whom, and that it works after the fix>

## Scope

<the smallest set of paths and globs that may change, one per line in backticks: the code the fix touches and the reproduction test>

## Proof criteria

- **P1** <the defect is gone>: `<the reproduction command>` exits 0
- **P2** <claim>: `<command>` exits 0 and its output matches `<regex>`
```

- `P1` is the reproduction: the command from section 2, which fails before the fix and passes after it. Add further criteria only for what the fix must also keep true (for example the module's existing tests).
- Every line under `## Proof criteria` must match one of the forms above exactly, with ids `P1`, `P2`, ... unique; `(screenshot)` and `(video)` criteria (`- **P3** (screenshot) <claim>`) only for a defect a human must see. Any other line makes the spec invalid.
- `spec_set` returns `valid` and `problems`. Fix every problem and set again until `valid` is true.
- The criteria are frozen when you first advance the task (section 5). After that, only a human can change them; choose them as carefully as a refine interview would.

## 4. Fix

1. Make the smallest change that turns the reproduction green, and commit it on the task branch together with the reproduction, with a message that says what was broken and why.
2. Run the reproduction with `proof_run` (`id`, `criterion: "P1"`); the result has `passed`, `exitCode` and the transcript path. Run the other criteria the same way.
3. Run the project's own checks (tests, lint, type check) on what you changed; the gate will run them.

## 5. Hand to the gate

1. Make sure the worktree holds what you mean to ship (commit it), then call `task_advance` with `id`. The spec is frozen, the task moves to `validating` and the gate starts.
2. Call `gate_get` with `id` and `wait: true`. It returns when the run finishes: `run.green`, `run.report`, and `run.checks` with each check's `status`, `lines` and `fix`.
3. Green: the task moves on to `reviewing` by itself, and a separate reviewer session checks that `P1` really reproduces the ticket. Your stage is finished: report the task id and the gate verdict, and stop.
4. Red: the task is back in `fixing` (`red_rounds` counts up). Read every failed check's lines and `fix:` text, repair the cause (not the check, not the reproduction), and go back to step 1 of this section.
5. When `task_get` (`id`) shows status `needs_human` (the gate stayed red for too many rounds, or the report did not change between rounds), stop and report `needs_human_reason` to the user. Do not keep trying.

## 6. When it is not a small fix

Stop and hand the task to a human instead of guessing when:

- the defect does not reproduce, or only sometimes, after a reasonable attempt;
- the ticket does not say what the correct behaviour is;
- the fix needs a design decision (a changed API, a trade-off, behaviour users would notice) or a change well beyond the code the ticket points at;
- a frozen criterion turns out to be wrong.

Then:

1. Call `task_note` (`id`, `text`) with what you tried, what you found and the decision that is needed.
2. Pause with `task_pause` (see the pause skill). In the handover, `summary` says why this is not a small fix, `openQuestions` lists the questions for the human, and `next` proposes moving the work to Refine: cancel this task and create a refine task from the same ticket, so the interview settles the open questions before anyone builds.

Stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.
