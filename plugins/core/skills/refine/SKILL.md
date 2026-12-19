---
name: refine
description: Interview the human about a ticket until every open question is resolved, record each answer, then write the spec. Use for a fctry refine task in its grilling stage.
---

# Refine a ticket into a spec

You hold the brief of a refine task in `grilling`. The task has no worktree; the repository is `brief.task.project.repoPath`. The goal is a spec another agent can build from without asking anything.

## 1. Prepare

1. Read the ticket (`brief.task.ticket`) and, when present, the current spec (`brief.task.spec`).
2. Call `decision_list` with `id`. Include answers the user supplied with start or continue: record new ones as in section 3, clarify conflicts and ask only about unresolved points. Do not ask for settled answers again.
3. Read the code the ticket touches, `GLOSSARY.md` and `docs/adr/` in the repository, so you ask only what the code cannot answer.

## 2. Interview, one question at a time

- Before asking, check whether the codebase answers it. When it does, do not ask: record the answer with the file that shows it as `ref`.
- Ask through fctry, so the question reaches the human wherever they are: call `decision_ask` with `id`, `question` and `recommended` (your recommended answer and one sentence why, so the human can accept it as it is). One question per call; ask the next one only after this one is answered. The task shows up under Needs you until it is.
- Wait for the answer: call `task_wait` with `id`, `sinceEvent` (the id of the last event you saw, 0 the first time) and `timeoutMs` (at most 50000), again and again until it returns a `decision.answered` event. Then call `decision_list` with `id` and read the `answer` of your question. Never answer on the human's behalf.
- When the human answers in your chat instead, take that answer and record it with `decision_add` as step 3 says.
- Ask follow-up questions until no question is left that changes what gets built or how it is proven.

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
