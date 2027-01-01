---
name: continue
description: Resume a fctry task and carry out the user's request in its current stage. Use for /fctry:continue with a task id and optional instructions, or when picking up work another agent left.
---

# Continue a fctry task

Usage: `<task id> [reviewer] [instructions...]`.

Only the exact word `reviewer` immediately after the task id selects the reviewer role. Keep **all remaining text**, including further lines, as the user's request for this session. No quotes needed. If the id is missing, ask for it and keep the request.

**Resuming is not the deliverable.** For example, `B-14 Fix the timeout and test slow responses` means fix and test it now, even if the handover suggests a different next step. Do not stop at a status update or just add the request to a plan.

1. Call `task_continue` once with `id`, `agent` (`{label, harness}` naming yourself) and `role: "reviewer"` only for the explicit role above. The request stays with you, not in the tool arguments. On `conflict`, report the message and what blocks the request; stop.
2. Recover the current state before editing:
   - With a handover, read `brief.handover.body` (`summary`, `done`, `next`, `openQuestions`, `files`). Briefly report the summary and any questions the request has not already answered. This is a progress update, not the end of the turn.
   - With a git snapshot, run `git rev-parse HEAD` and `git status --porcelain` in `brief.task.worktree.path`. Compare with `brief.handover.git.head` and `.dirty`. Report any mismatch with both values before editing; trust the current tree.
   - Without a handover, read `brief.feedback` and inspect `git log`, `git status` and `git diff` in the worktree if there is one.
3. Follow the enabled plugins' instructions in `brief.notes`. If `brief.skill` is null, report `brief.next` and why the requested work cannot run in this stage; stop.
4. Read `brief.skill.uri` with `skill_read`. When `brief.run` is not null, follow "When the stage asks for a model" in `skill://core/start/SKILL.md`. Give any stage subagent the request verbatim with the brief.
5. Work the stage **with the original request alongside the brief**. Within the role, stage rules and approved scope, act on the request first. Follow `brief.next` and the handover's `next` only where they still apply. Without a request, follow the brief and handover as usual.
6. Before finishing, check the result against the request. Report what you did, how you verified it and any part blocked by a specific rule or missing decision.

If present, apply the current working preferences in `brief.guidance` alongside the user's specific task instructions. The specific instructions take precedence. Preferences never override approvals, guards, role limits or the approved scope.

Check `decision_list` for answers since the handover. For clarifications within the stage, reuse an open question or ask with `decision_ask`. Use `task_wait` with the last event id as `sinceEvent` until the matching `decision.answered` arrives, then read the answer by id with `decision_list`. Keep the stage's pause and approval rules.
