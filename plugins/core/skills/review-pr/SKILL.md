---
name: review-pr
description: Review someone else's pull request in a detached fctry worktree and record the findings for the human to triage. Use in a reviewer session of a fctry review task in its reviewing stage.
---

# Review a pull request

You hold a brief with `role: "reviewer"` for a review task in `reviewing`. The pull request is `brief.task.input.pr`: `{number, url, title, author, headRef, baseRef}`. Nothing you find is posted by you; the human picks which findings are posted in the next stage.

Change nothing in the pull request: no commits, no pushes, no comments, no approvals on the code host.

## 1. Check out the head

The worktree `brief.task.worktree.path` is detached at the default branch. fctry already recorded the pull request's head as its branch and the pull request's base as its base (`brief.task.worktree.branch`, `brief.task.worktree.baseRef`), so the Changes tab and the change key compare against the right base; never change them (`task_update` refuses a base ref from an agent). In it:

1. `git fetch origin pull/<number>/head <baseRef>` (or `gh pr checkout <number> --detach` with the GitHub CLI).
2. `git checkout --detach FETCH_HEAD` when you fetched by hand; confirm `git rev-parse HEAD` is the pull request's head commit.

## 2. Review

Investigate the user's specific questions from start or continue and answer them when reporting the verdict. Still complete the checklist; only actual defects belong in the findings.

Inputs: the ticket (`brief.task.ticket`, which holds the pull request's description), the pull request's linked issue when there is one, and the diff `git diff $(git merge-base origin/<baseRef> HEAD)`. Read surrounding code wherever the diff alone does not show whether it is right.

Answer every item of the checklist, `skill_read` with `uri: "skill://core/review/references/checklist.md"`, against the diff. You may run the project's tests and read-only commands in the worktree.

One finding per defect: `severity` (`blocker`: must not merge, such as a security hole or data loss; `major`: wrong behaviour or a missing test for new logic; `minor`; `nit`), `file` (path in the repository), `line` (in the head version, or `null`), and `summary`: one sentence naming the defect and the fix, written so it can be posted as a comment as it is.

## 3. Submit

Call `review_submit` with `id`, `sessionId` (`brief.sessionId`), `verdict` and `findings`:

- `approve`: no `blocker` or `major` finding; `minor` and `nit` findings may come along.
- `changes-requested`: at least one finding, at least one of them `blocker` or `major`.

The daemon moves the task to `triage` after submission. Do not call `task_advance`: the human chooses which findings to post. Report the verdict and the finding counts per severity, then end your turn. Do not wait for triage.

Stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.
