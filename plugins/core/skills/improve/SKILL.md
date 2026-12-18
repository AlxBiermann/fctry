---
name: improve
description: Turn a recurring class of corrected mistakes into an enforcer that catches it mechanically. Use for a fctry improve task in its working stage.
---

# Enforce a correction class

You hold the brief of an improve task in `working`. The class is `brief.task.input.class`; the ticket body lists the corrections that make it recur. The goal: the mistake can no longer land unnoticed, because something mechanical rejects it.

## 1. Understand the mistake

Use the examples and constraints supplied with start or continue to identify the rule. Include relevant user examples when proving that the enforcer rejects the mistake.

1. Call `correction_list` with `class` (and `project`: `brief.task.project.id`). Read every `source` and `note`; for a source like `task:B-14/review:2/R2-F1`, call `review_get` with that task's `id` to see the finding in context.
2. Write down, in one sentence, the rule that every one of these corrections broke. When the corrections do not share one rule, say so with `task_note` (`id`, `text`) and pause with `task_pause`; a human reclassifies them.

## 2. Pick the lowest layer that can hold the rule

Prefer the first that works, in this order:

1. Architecture: make the mistake impossible to express (one module owns it, a single constructor, a removed option).
2. Types: the type system rejects it.
3. Lint: a lint rule or a dependency boundary rule rejects it.
4. Test: a test fails when the mistake is made.
5. Gate check: call `gate_config` first. Only for a repository gate, add a check to `.fctry/gate.json`. It takes effect after merge; say so in your report. A user gate ignores this file; never change local project settings.
6. Skill text: an instruction in a skill or `AGENTS.md`. Last resort: it relies on an agent reading it.

## 3. Implement and prove it

Work only in `brief.task.worktree.path`, on `brief.task.worktree.branch`.

1. Implement the enforcer.
2. Show that it fails on the earlier mistake: reintroduce one of the corrected mistakes (from a source's diff, or reconstructed), run the enforcer, and keep its failing output. Then revert the reintroduction.
3. Show that it passes on the current tree, and that the project's own checks still pass.
4. Commit the enforcer with a message naming the class.
5. Record it with `task_note` (`id`, `text`): the layer, the enforcer, the failing output on the mistake, the passing run.

## 4. Rule and validate

1. Call `correction_rule` with `class` and `rule`: one sentence naming the enforcer and where it lives, for example `lint rule no-raw-sql in eslint.config.js`.
2. Call `task_advance` with `id`, then `gate_get` with `id` and `wait: true`.
3. Green: the task moves to `enforced`. Report the class, the rule and the branch the human merges.
4. Red: the task is back in `working`. Repair what the failed checks name, then advance again.

Stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.
