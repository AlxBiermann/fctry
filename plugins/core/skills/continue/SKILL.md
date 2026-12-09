---
name: continue
description: Continue a paused fctry task from its handover. Use when the user runs /fctry:continue with a task id, or when you pick up a task another agent left.
---

# Continue a fctry task

Arguments: `<task id> [reviewer]`.

1. Call `task_continue` with `id`, `agent` (`{label, harness}` naming yourself) and `role: "reviewer"` only when the second argument is `reviewer`.
2. Read the handover in `brief.handover.body`: `summary`, `done`, `next`, `openQuestions`, `files`. Tell the user the summary and the open questions in a few lines.
3. Check the worktree against the snapshot in `brief.handover.git`:
   - run `git rev-parse HEAD` and `git status --porcelain` in `brief.task.worktree.path`;
   - when `HEAD` differs from `git.head`, or the worktree is dirty while `git.dirty` was false (or the reverse), say so with both values before you change anything, and take the current tree as the truth.
4. When `brief.handover` is null, nobody left a handover (`brief.next` begins `No handover was left. Inspect the worktree first.`). Read `git log`, `git status` and `git diff` in the worktree and `brief.feedback` before doing anything else.
5. Read the stage skill: `skill_read` with `uri: brief.skill.uri`, and follow it. When `brief.skill` is null, report `brief.next` and stop.
6. Proceed with `brief.next`, then with the handover's `next` items that still apply.

When `task_continue` is refused with `conflict`, the task needs a human, is done or is cancelled: report the message and stop.
