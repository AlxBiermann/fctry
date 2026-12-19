---
name: validate
description: Wait for the fctry gate of a task that is validating and act on its verdict. Use when a brief puts you in a validating stage, where the daemon runs the gate and no agent changes anything.
---

# Validate

The daemon drives this stage: it runs the gate on the task's worktree and moves the task when the run finishes. You change nothing here, not even to make a check pass.

## The gate

- Checks run in this order: the project's checks from local project settings or `.fctry/gate.json` in the main checkout (never the branch's copy), the checks of enabled plugins (`<pluginId>:<id>`), then the built-in `proofs` check, which runs every frozen command criterion and requires a current proof for each screenshot and video criterion.
- Each check ends `pass`, `fail` or `skip` (no changed file matches its `files`). A run over the gate's time budget fails the running and every later check with `not run: gate budget of <n> s exceeded`.
- The report lists `✔ <id>` per passed or skipped check and `✖ <id>` with its output lines and `fix: <text>` per failed one. Its last line is `gate: GREEN` or `gate: RED (<ids>)`.
- Green, with the forward guards passing: the task moves forward. Red: it goes back to the agent stage with the red round counted, and after too many rounds, or a report that did not change, it waits for a human.

## What to do

Address the user's questions about specific checks in your report. If you return to the agent stage, carry the original instructions from start or continue verbatim alongside the new brief, including when delegating.

1. Call `gate_get` with `id` and `wait: true`; it returns when the running gate finishes.
2. Call `task_get` with `id` and look at `stage` and `status`:
   - status `needs_human`: report `needs_human_reason` and stop.
   - a stage worked by a reviewer (`reviewing`): stop. The author never reviews its own work; a separate reviewer session takes it from here.
   - a stage without an agent (a human approves or merges): report where the task is and stop.
   - back in the agent stage you came from (the gate was red): call `task_start` with `id` and the same `agent` (it replaces your open session of the same role and returns a fresh brief whose `gate`, `limits` and `next` show the red run), read `brief.skill.uri` with `skill_read`, and follow it from its start with that brief, as the build skill's "Hand to the gate" does. When `brief.run` is not null, work the stage as "When the stage asks for a model" in `skill://core/start/SKILL.md` says.

Stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.
