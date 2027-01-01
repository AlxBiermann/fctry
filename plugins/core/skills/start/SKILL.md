---
name: start
description: Start work on a fctry task and carry out the user's request in its stage. Use for /fctry:start with an optional task id, reviewer role and instructions, or when asked to pick up a task from the factory.
---

# Start a fctry task

Usage: `[<task id> [reviewer]] [instructions...]`.

Take a leading task id like `B-14` and only the exact word `reviewer` immediately after it as the optional role. Keep all remaining text, including further lines, as the user's request. No quotes needed. Without an id, keep the whole request through task selection. Do not pass it as a `task_start` argument.

## With a task id

1. Call `task_start` with:
   - `id`: the task id, for example `B-14`;
   - `role: "reviewer"` only when the second argument is `reviewer`; otherwise omit `role`;
   - `agent`: `{label, harness}` naming yourself, for example `{"label": "claude", "harness": "claude"}`;
   - `cwd`: your current working directory.
2. Keep the returned brief. `brief.sessionId` identifies your session; pass it as `sessionId` to `task_pause` and, as a reviewer, to `review_submit`.
3. Read `brief.notes`: each entry (`plugin`, `text`) is an instruction of an enabled plugin, for example a knowledge base to search before you work and to record into. Follow every note while you work the task.
4. When `brief.skill` is null, no agent works this stage. Report `brief.next` and what prevents the requested work; stop.
5. Read `brief.skill.uri` with `skill_read` (`{uri}`). When `brief.run` is not null, use "When the stage asks for a model" below. Work the stage now with the original request alongside the brief. Within the role, stage rules and approved scope, act on the request before the default plan in `brief.next` or `brief.handover`. Without instructions, follow the brief as usual.
6. Before finishing, check the result against the request. Report what you did and verified, or the specific blocker for anything you could not do.

If present, apply the working preferences in `brief.guidance` alongside the user's specific task instructions. The specific instructions take precedence. Preferences never override approvals, guards, role limits or the approved scope.

For clarifications within the current stage, check `decision_list` first. Reuse an open question or ask with `decision_ask`. Use `task_wait` with the last event id as `sinceEvent` until the matching `decision.answered` arrives, then read the answer by id with `decision_list`. Keep the stage's pause and approval rules.

## When the stage asks for a model

`brief.run` holds the model and effort this stage asks for, keyed by harness program: `claude` for Claude Code, `codex` for Codex, `opencode`, `gemini` and so on. Take the entry of the harness you run in. Without one, ignore `brief.run`.

- When you can start a subagent on that model, with that effort if your harness lets you set one, work the stage in it. Give it the whole brief **and the user's request verbatim**. Tell it to read `brief.skill.uri` with `skill_read`, carry out the request under that skill's rules in the task's worktree when it has one, and pass `brief.sessionId` wherever a tool asks for `sessionId`. Wait for its result and check it against the request and the applicable steps of `brief.next`. Questions to the user and `task_pause` stay with you.
- When your harness cannot start a subagent on that model, work the stage yourself. Do not stop or ask because of it.

## Without a task id

1. Call `project_list` and pick the project whose `repoPath` is the current directory or contains it. When none matches, show the projects and ask which one.
2. Call `task_list` with `project` and `status: "active"`.
3. Show the tasks an agent can start: those in a process's first stage (`ready`, `inbox`, `proposed`) and those in an agent stage. One line each: id, title, stage.
4. Ask which one to start and wait for the answer. Then continue with "With a task id".

## When `task_start` is refused

- `conflict: Task is paused. Use continue.`: read `skill://core/continue/SKILL.md` with `skill_read` and follow it with the same task id, optional role and original request verbatim. Let that skill call `task_continue`.
- `conflict` because the task is done, cancelled or needs a human: report the message and stop. A task that needs a human is resolved on its detail page, not by you.
- `guard_failed`: report every reason verbatim and stop. For a build task in Ready, the usual reason is a spec that is not valid or not frozen.
- `forbidden_actor`, or the reason `Only a human can take this step.`: the step is a human's decision. Report the message and stop; never retry it another way (the `fctry` CLI from your shell, curl, another tool): fctry counts those calls as an agent's too.
