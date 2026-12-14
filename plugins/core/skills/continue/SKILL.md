---
name: continue
description: Continue a paused fctry task from its handover. Use when the user runs /fctry:continue with a task id and optional instructions, or when you pick up a task another agent left.
---

# Continue a fctry task

Arguments: `<task id> [reviewer] [instructions...]`.

Only the exact word `reviewer` immediately after the task id selects the reviewer role. Treat all remaining text as the user's instructions for this session, without requiring quotes. Keep these instructions separate from the `task_continue` arguments.

1. Call `task_continue` with `id`, `agent` (`{label, harness}` naming yourself) and `role: "reviewer"` only when the second argument is `reviewer`.
2. Read the handover in `brief.handover.body`: `summary`, `done`, `next`, `openQuestions`, `files`. Tell the user the summary and the open questions in a few lines.
3. Check the worktree against the snapshot in `brief.handover.git`:
   - run `git rev-parse HEAD` and `git status --porcelain` in `brief.task.worktree.path`;
   - when `HEAD` differs from `git.head`, or the worktree is dirty while `git.dirty` was false (or the reverse), say so with both values before you change anything, and take the current tree as the truth.
4. When `brief.handover` is null, nobody left a handover (`brief.next` begins `No handover was left. Inspect the worktree first.`). Read `git log`, `git status` and `git diff` in the worktree and `brief.feedback` before doing anything else.
5. Read `brief.notes`: each entry (`plugin`, `text`) is an instruction of an enabled plugin, for example a knowledge base to search before you work and to record into. Follow every note while you work the task.
6. When `brief.skill` is null, report `brief.next` and stop. Otherwise read the stage skill with `skill_read` (`uri: brief.skill.uri`).
7. Within the role and stage rules, follow the user's instructions first. They take precedence over the handover's plan. Proceed with `brief.next` and the handover's `next` items only insofar as they still apply. When `brief.run` is not null, follow "When the stage asks for a model" in `skill://core/start/SKILL.md` and pass the user's instructions verbatim alongside the brief to any subagent working the stage.

When `task_continue` is refused with `conflict`, the task needs a human, is done or is cancelled: report the message and stop.
