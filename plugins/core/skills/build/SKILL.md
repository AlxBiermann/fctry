---
name: build
description: Implement a fctry build task in its worktree until the gate is green and every proof criterion is proven. Use for a fctry build task in its building stage, including fix rounds after a red gate or a review.
---

# Build

You hold the brief of a build task in `building`. The spec (`brief.task.spec`) is the contract; its proof criteria (`brief.task.criteria`) are frozen and decide when you are done.

## Rules

- Carry out the user's instructions from start or continue within scope, including on a fresh brief after a red gate. Verify the requested behaviour before advancing. Explain any conflict with the frozen spec instead of silently dropping the request.
- Work only in `brief.task.worktree.path`, on the branch `brief.task.worktree.branch`. Never touch the main checkout at `brief.task.project.repoPath` or another task's worktree.
- Stay inside the spec's `## Scope`. Anything else you find goes into `task_note` (`id`, `text`), not into the diff.
- Never change the gate in local project settings or `.fctry/gate.json`. The gate never reads the branch's copy. Changing it is a finding in review.
- Never change the proof criteria. When a criterion is wrong, say why with `task_note` and pause with `task_pause`; only a human can change frozen criteria.

## 1. Answer feedback first

When `brief.feedback` is not empty, this is a fix round (`brief.task.fixRound`) or the pull request got comments. Before any new work, handle every item:

- `type: "finding"` (id like `R1-F2`): fix it, then call `review_resolve` with `id` (the task), `finding` (the finding id) and `resolution`: `fixed`, `ticket:<ref>` when it becomes separate work, or `wontfix: <reason>`. Every `blocker` and `major` finding must have a resolution before the review can approve; use `wontfix` only with a reason a reviewer will accept.
- `type: "feedback"`: fix it, then call `feedback_resolve` with `id` (the task) and `feedback` (the item id).

When `brief.gate` is present and not green, read `brief.gate.report`: each `✖ <id>` block lists the failing lines and a `fix:` line. Repair those first.

## 2. Build in small steps

1. Make one small change at a time and commit it on the task branch with a message that says what and why.
2. Try each command criterion early and again after related changes: `proof_run` with `id` and `criterion` (for example `P1`). The result has `passed`, `exitCode` and the transcript path; read the transcript when it fails.
3. Run the gate's checks yourself as you go: `brief.checks` lists each check's `id`, the command it runs (`run`) and the globs it is limited to (`files`, null for every change). Run each command in the worktree and make it pass before you hand to the gate; a red gate costs a round. `brief.limits` says how many rounds are left: after `redRoundsLeft` more red gate runs, or `fixRoundsLeft` more reviews that request changes, a human is asked.

## 3. Prove visual criteria

For each `(screenshot)` or `(video)` criterion, after the last code change:

1. Capture it into a directory outside the worktree (for example the system temp directory). A file left in the worktree changes the task's change key and makes every proof stale.
2. Call `proof_attach` with `id`, `criterion`, `kind` (`screenshot` or `video`), `path` and a one-sentence `caption`. Screenshots: png, jpg, jpeg, webp or gif; videos: mp4, webm or mov; at most 200 MB.

A proof counts only at the change key it was recorded at. Any later edit in the worktree makes it stale; attach again after it.

## 4. Hand to the gate

1. Make sure the worktree holds what you mean to ship (commit it), then call `task_advance` with `id`. The task moves to `validating` and the gate starts. After a red gate, `task_advance` is refused with `guard_failed: Nothing changed since the red gate run` until the worktree changed: fix the failed checks first.
2. Call `gate_get` with `id` and `wait: true`. It returns when the run finishes: `run.green`, `run.report`, and `run.checks` with each check's `status`, `lines` and `fix`.
3. Green: the task moves on to `reviewing` by itself, and a separate reviewer session reviews it. Your stage is finished: report the task id and the gate verdict, and stop.
4. Red: call `task_get` with `id`. When its status is `needs_human` (the gate stayed red for too many rounds, or the report did not change between rounds), stop and report `needs_human_reason` to the user; do not keep trying.
5. Otherwise the task is back in `building` (`red_rounds` counts up). Call `task_start` with `id` and the same `agent`: it replaces your session and returns a fresh brief whose `gate`, `limits` and `next` show the red run. Follow this skill again from section 1 with that brief: read every failed check's lines and `fix:` text and repair the cause, not the check.

Stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.
