---
name: ship
description: Push an approved fctry build or fix task, open its pull request, and report CI, review comments and the merge back to fctry. Use for a fctry build or fix task in its PR stage.
---

# Ship

You hold the brief of a build or fix task in `pr`: the gate is green and the review approved. fctry never talks to the code host; you do, with your own `git` and `gh` (or the host's equivalent), and report what you see.

Apply the user's instructions from start or continue before taking any external action. Respect limits such as checking CI only; do not publish private context or infer permission to merge.

## 1. Open the pull request

When `brief.task.pr` is null:

1. In `brief.task.worktree.path`, push the branch: `git push -u origin <brief.task.worktree.branch>`. Never force-push over someone else's commits. For tickets whose `source` starts with `github-security:`, first check the branch name, commits and diff for private details. If disclosure is uncertain, pause and ask a human before pushing.
2. Open one pull request against `brief.task.project.defaultBranch`. For `github-security:` tickets, use a neutral dependency update title and describe only the dependency change and a high-level test result. Never publish the alert, advisory identifiers, ticket links, internal evidence, raw logs or review findings, even in comments. **Skip the usual template** and continue with step 3.

   For all other tickets, use `brief.task.title` and include, in order:
   - the spec's `## Goal`;
   - `Proofs`: each criterion id and claim with how it is proven (the command and its expected exit, or the attached screenshot or video), from `proof_list` (`id`);
   - `Review`: one line per round from `review_get` (`id`): verdict and finding counts, and every `blocker` and `major` finding with its resolution;
   - a link to the ticket (`brief.task.ticket.url`) when there is one.

3. Call `pr_set` with `id`, `number`, `url`, `state: "open"` and, when known, `ci`.

## 2. While the pull request is open

Check the pull request when you are asked to, or poll it at a calm pace (every few minutes), and report every change:

- CI: `pr_set` with `id`, `number`, `url`, `state: "open"` and `ci`: `passing`, `failing`, `pending` or `unknown`. Add `comments` with the number of unanswered review comments.
- Review comments and failing CI that need a code change: call `feedback_add` with `id` and `items`, one per comment: `{source, body, file, line}`, with `source` naming where it came from (for example `github:review-comment/123456` or `ci:test`). The task goes back to `building` (`fixing` for a fix task) with its rounds reset; your stage is finished, and the build or fix skill takes the feedback from there.
- Merged: `pr_set` with `state: "merged"`. The task moves to `merged` and its worktree is removed when clean.
- Closed without merge: `pr_set` with `state: "closed"`, then tell the user; a human decides whether to cancel the task.

Never merge the pull request yourself unless the human told you to in this session.

Stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.
