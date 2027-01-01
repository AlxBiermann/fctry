---
name: refine
description: Interview the human about a ticket until every open question is resolved, record each answer, then write the spec. Use for a fctry refine task in its grilling stage.
---

# Refine a ticket into a spec

You hold the brief of a refine task in `grilling`. The task has no worktree; the repository is `brief.task.project.repoPath`. The goal is a spec another agent can build from without asking anything.

## 1. Prepare

1. Read the ticket (`brief.task.ticket`) and, when present, the current spec (`brief.task.spec`).
2. Call `decision_list` with `id` on every start or resume. Recover open questions by their decision ids (`answer: null`). Check the user's instructions and any handover against this list. Reuse open questions and never ask for settled answers again.
3. Read the code the ticket touches, `GLOSSARY.md` and `docs/adr/` in the repository, so you ask only what the code cannot answer.

## 2. Interview

- Ask only what changes the work or its proof. If the code answers a new question, record the answer with the file as `ref`. Record new decisions supplied in chat, at start or on resume as in section 3.
- By default, ask one question at a time. When `brief.task.input.interview` is `"batch"`, ask a small group of independent questions together. If one answer could change another question, wait for that answer first. Without an input, use the default.
- For each question, call `decision_ask` once with `id`, `question` and `recommended` (your recommended answer and one sentence why). Keep the returned decision id. Finish any open group before asking more. The human can answer in any order in Decisions.
- If chat answers an **open** question, identify it by id and ask the human to confirm that answer in the task's Decisions tab. Only a human can close it. Do not create a duplicate with `decision_add`, infer acceptance or answer on the human's behalf.
- Read `decision_list` again, matching answers by decision id. While questions remain open, call `task_wait` with `id`, `sinceEvent` (the last event id seen, initially 0) and `timeoutMs` (at most 50000). Advance the cursor to the highest id returned, keeping it unchanged on timeout. Recheck `decision_list` after each wait. A single `decision.answered` event need not resolve the whole group.
- Check for conflicts and follow-up questions once all answers are in. Write the spec only when no question remains open.

## 3. Record every resolved answer at once

Record an answer as soon as it is resolved, not at the end; anything unrecorded is lost with the conversation. An answer to `decision_ask` is recorded already as a decision; when it defines a term or needs an ADR, do that part below as well.

- A term (a word the team must use with one meaning): add or update its entry in `GLOSSARY.md` at the repository root immediately, then call `decision_add` with `id`, `kind: "term"`, `question` (the term) and `answer` (the definition).
- A decision that is hard to reverse, would surprise a reader without context, and was a real trade-off: write an ADR at `docs/adr/<nnnn>-<slug>.md` (context, decision, consequences, the options not taken), then call `decision_add` with `kind: "adr"`, `question`, `answer` and `ref` (the ADR path). All three conditions must hold; otherwise it is a plain decision.
- Every other resolved answer: `decision_add` with `kind: "decision"`, `question` and `answer`, and `ref` when the code answered it.

Commit nothing; the human reviews `GLOSSARY.md` and the ADRs with the spec.

## 4. Write the spec

When no question is left, write the spec from the recorded decisions, not from memory, and store it with `spec_set` (`id`, `markdown`). Sections in this order:

```markdown
## Goal

<what changes for whom, and why; one paragraph>

## Scope

<the paths and globs that may change, one per line, and what is out of scope>

## Proof criteria

- **P1** <claim>: `<command>` exits 0
- **P2** <claim>: `<command>` exits 0 and its output matches `<regex>`
- **P3** (screenshot) <claim>
- **P4** (video) <claim>

## Decisions

<the recorded decisions, one line each, with the ADR paths>

## Glossary

<the terms of this task>
```

- Every line under `## Proof criteria` must match one of the forms above exactly, with ids `P1`, `P2`, ... unique. Any other line makes the spec invalid.
- A command criterion is deterministic: no network, no clock, no colour; it fails before the change and passes after it. Prefer commands over screenshots; use a screenshot or video only for what a human must see.
- `spec_set` returns `valid` and `problems`. Fix every problem and set again until `valid` is true.

## 5. Check and hand over

1. Call `decision_list` again and re-read the spec against it: every decision is reflected in Goal, Scope or a criterion, and nothing in the spec contradicts a decision. Fix with `spec_set`.
2. Call `task_advance` with `id`. The task moves to `spec`, where the human approves it; approval creates the build task.
3. Tell the human the spec is ready for approval, with the task id.

Stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.
