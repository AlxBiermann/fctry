---
name: pause
description: Pause the current fctry task and leave a handover for the next agent. Use when the user runs /fctry:pause, when your session must end before the stage is finished, or when you are told to stop.
---

# Pause a fctry task

Usage: `[<task id>] [instructions...]`.

Only a leading task id like `B-14` selects the task. Use all remaining text, including further lines, in the handover. Record new context in `summary`, requested next work in `next` in the user's order, and unresolved questions in `openQuestions`. Do not perform that work now or mark it as done.

1. Stop editing. Commit nothing and push nothing because of the pause; the worktree stays exactly as it is.
2. Write the handover from what happened in this session. Every field is required; use an empty list when there is nothing:
   - `summary`: two or three sentences: what the task is about and where it stands now.
   - `done`: the steps finished in this session, one item each.
   - `next`: the next steps in order, concrete enough that another agent can start on the first one without asking.
   - `openQuestions`: questions only the human or the next agent can answer.
   - `files`: the paths you changed or that matter for the next step, relative to the worktree.
3. Call `task_pause` with `handover` and:
   - `id` when you know the task id (an argument, or the brief of this session);
   - otherwise `cwd`: your current directory inside the task's worktree;
   - `sessionId`: `brief.sessionId` when you have it.
4. Report the task id and the line `Continue with /fctry:continue <id>`.

When `task_pause` answers `not_found` with `No task for this directory. Pass the task id.`, ask the user for the task id and call it again with `id`. When it answers `conflict`, the task is not active (already paused, needs a human, done or cancelled): report the message as it is.
