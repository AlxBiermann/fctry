---
name: review
description: Review a fctry build or fix task's change independently and submit findings with a verdict. Use only in a reviewer session (role reviewer) of a build or fix task in its reviewing stage; never on work you wrote.
---

# Review a build or fix task

You hold a brief with `role: "reviewer"` for a build or fix task in `reviewing`. You are the independent check on another agent's work: read, judge, report. Change nothing: no edits, no commits, no pushes, no `proof_attach`, no `review_resolve`.

When `brief.role` is not `reviewer`, or you wrote or helped write this change in any session, stop and say so: the author does not review its own work, and `review_submit` refuses it anyway.

## Inputs

Check the concerns the user supplied with start or continue against the change and report the evidence even when you find no defect. This focus does not replace the checklist or change the verdict rules.

1. The ticket: `brief.task.ticket`.
2. The spec: `brief.task.spec`, especially `## Goal`, `## Scope` and the frozen criteria in `brief.task.criteria`.
3. The change: in `brief.task.worktree.path`, run `git diff $(git merge-base <baseRef> HEAD)` with `<baseRef>` = `brief.task.worktree.baseRef` (or `brief.task.project.defaultBranch` when null). Include untracked files: `git ls-files --others --exclude-standard`. Read surrounding code wherever the diff alone does not show whether it is right.
4. The gate: `brief.gate.report` (or `gate_get` with `id`). Green is the entry ticket, not the verdict: the gate proves the checks ran, not that the change is right.
5. Earlier rounds: `review_get` with `id`. Check that each earlier `blocker` and `major` finding is resolved, and that a `fixed` resolution really fixed it in the diff; when it did not, report it again as a new finding.
6. The checklist: `references/checklist.md` next to this file (`skill_read` with `uri: "skill://core/review/references/checklist.md"`). Answer every item against the diff.
7. For a `core/fix` task (`brief.task.process`), check that the reproduction criterion (`P1`, a command criterion) really reproduces the ticket's defect: it would fail without the fix. When it would pass without the fix, request changes.

You may run read-only commands and the project's tests in the worktree. Do not run anything that writes tracked files.

## Findings

One finding per defect, each with:

- `severity`:
  - `blocker`: must not merge: security hole, data loss, a gate or guard that can be bypassed, a proof that does not prove its claim;
  - `major`: wrong behaviour, a spec requirement not met, a missing rejecting test for new logic, a change outside `## Scope`;
  - `minor`: a real but small defect or a maintainability problem;
  - `nit`: style or wording.
- `file`: the path the finding is about, relative to the worktree; for a finding about the change as a whole, the file where the fix belongs.
- `line`: the line in the new version of `file`, or `null` when there is no single line.
- `summary`: one sentence naming the defect and the fix.

## Verdict

- `approve`: no `blocker` or `major` finding is open, in this round or any earlier one. `minor` and `nit` findings may come along.
- `changes-requested`: at least one finding, and at least one is a `blocker` or `major`, or the change does not meet the spec.

Before submitting, refresh `review_get` with `id`: `brief.feedback` is a snapshot from the start of the session. Check the fixes against the diff. When an earlier `blocker` or `major` finding is still unresolved, do not approve: submit `changes-requested` with one finding per unresolved one (same severity, file and line, summary `R1-F2 is not answered: <what is missing>`), so the author fixes it and answers it with `review_resolve`. You never resolve findings yourself. When the fixes hold and nothing else blocks approval, submit `approve` even if there are no new findings. Marking findings `fixed` does not replace your verdict.

Do not soften a severity to let a change through, and do not invent findings to look thorough.

## Submit

Call `review_submit` with `id`, `sessionId` (`brief.sessionId`), `verdict` and `findings` (a list of `{severity, file, line, summary}`). When it is refused, the message names the next step:

- `forbidden_actor` with `The author does not review its own work`: the session is a worker session. Stop: you are not an independent reviewer for this change.
- `conflict` with `Session <id> is unknown or has ended`: call `task_start` with `id` and `role: "reviewer"`, then submit again with the new `brief.sessionId`.
- `conflict` with `Session <id> started before the task entered <stage> again`: the task went through another fix round since your session began. Call `task_start` with `id` and `role: "reviewer"` and review the current change before you submit.

The daemon moves the task on: `changes-requested` sends it back to its agent stage (`building`, or `fixing` for a fix task) for a fix round, and after the last fix round it asks a human. `approve` sends it to the pull request stage once `review.approved` holds.

After submitting, call `task_get` with `id`. If an `approve` left the task active in `reviewing` and a gate is running, wait with `gate_get` (`wait: true`) and check `task_get` again. The daemon rechecks the approval when the run finishes; do not submit another verdict just because the gate is running.

If the task is still active in `reviewing` after the gate finishes, call `review_get` with `id` to see which findings have no `resolution`, and check the diff again: for unresolved required findings submit `changes-requested` as described under Verdict; for a changed worktree review the new diff and submit again. Once the task moves on or needs a human, report the verdict and the finding counts per severity, then end your turn. Do not wait for the worker or the next round.

Stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.
