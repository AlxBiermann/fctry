---
name: start
description: Start work on a fctry task and follow the skill of its stage. Use when the user runs /fctry:start, optionally with a task id and the word reviewer, or asks you to pick up a task from the factory.
---

# Start a fctry task

Arguments: `<task id> [reviewer]`.

## With a task id

1. Call `task_start` with:
   - `id`: the task id, for example `B-14`;
   - `role: "reviewer"` only when the second argument is `reviewer`; otherwise omit `role`;
   - `agent`: `{label, harness}` naming yourself, for example `{"label": "claude", "harness": "claude"}`;
   - `cwd`: your current working directory.
2. Keep the returned brief. `brief.sessionId` identifies your session; pass it as `sessionId` to `task_pause` and, as a reviewer, to `review_submit`.
3. Read `brief.notes`: each entry (`plugin`, `text`) is an instruction of an enabled plugin, for example a knowledge base to search before you work and to record into. Follow every note while you work the task.
4. When `brief.skill` is not null, read `brief.skill.uri` with `skill_read` (`{uri}`) and follow that skill to the letter. It is the instruction for this stage. When `brief.run` is not null, first read "When the stage asks for a model" below.
5. When `brief.skill` is null, the stage is not worked by an agent. Tell the user `brief.next` and stop.

## When the stage asks for a model

`brief.run` holds the model and effort this stage asks for, keyed by harness program: `claude` for Claude Code, `codex` for Codex, `opencode`, `gemini` and so on. Take the entry of the harness you run in. Without one, ignore `brief.run`.

- When you can start a subagent on that model, with that effort if your harness lets you set one, work the stage in it. Give it the whole brief and tell it to read `brief.skill.uri` with `skill_read`, follow that skill to the letter in `brief.task.worktree.path`, and pass `brief.sessionId` wherever a tool asks for `sessionId`. Wait for its result and check it against `brief.next`. Questions to the user and `task_pause` stay with you.
- When your harness cannot start a subagent on that model, work the stage yourself. Do not stop or ask because of it.

## Without a task id

1. Call `project_list` and pick the project whose `repoPath` is the current directory or contains it. When none matches, show the projects and ask which one.
2. Call `task_list` with `project` and `status: "active"`.
3. Show the tasks an agent can start: those in a process's first stage (`ready`, `inbox`, `proposed`) and those in an agent stage. One line each: id, title, stage.
4. Ask which one to start and wait for the answer. Then continue with "With a task id".

## When `task_start` is refused

- `conflict: Task is paused. Use continue.`: call `task_continue` with the same `id` and follow the continue skill (`skill://core/continue/SKILL.md`) instead.
- `conflict` because the task is done, cancelled or needs a human: report the message and stop. A task that needs a human is resolved on its detail page, not by you.
- `guard_failed`: report every reason verbatim and stop. For a build task in Ready, the usual reason is a spec that is not valid or not frozen.
- `forbidden_actor`, or the reason `Only a human can take this step.`: the step is a human's decision. Report the message and stop; never retry it another way (the `fctry` CLI from your shell, curl, another tool): fctry counts those calls as an agent's too.
