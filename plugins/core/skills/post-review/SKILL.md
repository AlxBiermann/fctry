---
name: post-review
description: Post the pull request review findings the human selected as comments on the pull request. Use for a fctry review task in its posting stage.
---

# Post a pull request review

You hold the brief of a review task in `posting`. The human has chosen in triage which findings go out. The pull request is `brief.task.input.pr` (`number`, `url`).

Apply the human's instructions from start or continue before posting. If they conflict with the triaged selection, ask for a decision before publishing anything.

1. Call `review_get` with `id`. Take the latest round in `rounds` (the first; they are newest first). Post exactly the findings with `post: true`; never post one with `post: false` or `null`, and never add, merge or reword findings beyond turning them into a comment.
2. Post them as one review on the pull request with your own tools, for example `gh api repos/<owner>/<repo>/pulls/<number>/reviews` with a line comment per finding (`path` = `file`, `line` = `line`, body = `summary`). A finding with `line: null`, or on a line outside the diff, goes into the review body as `<file>: <summary>`.
3. Submit the review as a comment, not as an approval or a change request, unless the human asked for that in this session.
4. When posting fails part-way, do not post again blindly: read the pull request's comments, post only what is missing, and report what happened with `task_note` (`id`, `text`).
5. Call `task_advance` with `id`. The task moves to `posted`.

Report the number of findings posted and the review's URL; your stage is finished.

Stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.
