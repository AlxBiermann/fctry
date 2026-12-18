---
name: maintain
description: Validate a dependency update pull request with the fctry gate, repair what the update breaks, and report CI. Use for a fctry maintain task in its working stage.
---

# Maintain a dependency update

You hold the brief of a maintain task in `working`. `brief.task.input` holds the pull request (`pr`: `number`, `url`, `headRef`, `author`) and the update (`update`: `ecosystem`, `package`, `from`, `to`, `semver`). Your job is to get the update green with the smallest change, not to improve anything else.

Use the user's compatibility concerns and constraints from start or continue when testing the update and choosing repairs. Report the results for the cases they named without widening the update.

## 1. Check out the head

The worktree `brief.task.worktree.path` is detached at the default branch. fctry already recorded the pull request's head as its branch and the default branch as its base (`brief.task.worktree.branch`, `brief.task.worktree.baseRef`); never change them (`task_update` refuses a base ref from an agent). In it:

1. `git fetch origin <headRef>` and `git checkout --detach FETCH_HEAD`.
2. Install dependencies the way the project does (for example `pnpm install --frozen-lockfile`).

## 2. Run the gate

1. Call `task_advance` with `id`. The task moves to `validating` and the gate runs.
2. Call `gate_get` with `id` and `wait: true`.
3. Green: the task moves to `ready`. Continue with "Push and report".
4. Red: the task is back in `working`. Read every failed check's lines and `fix:` text and the package's changelog between `from` and `to`. Repair only what the update broke (changed APIs, types, deprecations, snapshots), commit each repair with a message naming the package and the change, and run the gate again from step 1.
5. When `task_get` (`id`) shows status `needs_human`, or the repair needs more than adapting to the new version (a redesign, a pinned older version, dropping the update), stop and tell the human why with `task_note` (`id`, `text`).

## 3. Push and report

1. When you committed repairs, push them to the pull request's branch: `git push origin HEAD:<headRef>`. Never force-push.
2. Read the pull request's CI state with your own tools and call `pr_set` with `id`, `number`, `url`, `state: "open"` and `ci` (`passing`, `failing`, `pending` or `unknown`). When you know them, add `checks` (`[{name, state}]`, one per CI step), `conflicts` (it has merge conflicts) and `behind` (commits its base is ahead): the card shows them. Report `mergeable: true` only if the host explicitly confirms a non-draft, unblocked pull request and you have complete checks, CI, conflicts and behind for that head in the same report. Never infer it from the local gate or missing data. Report again when it changes while you are still here.
3. When the pull request is merged, call `pr_set` with `state: "merged"`; the task finishes.

Merging is the human's decision (`Approve and merge` on the task page). Report the gate verdict, the repairs you pushed and the CI state; your stage is finished.

Stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.
