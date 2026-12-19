---
name: retro
description: Hold a retrospective over the recent work of one fctry project or of all projects. Find what went wrong more than once or slowed tasks down, ask the user what the records do not show, and turn each finding into a correction class, a knowledge base entry, a follow-up task or a recommendation. Use when the user runs /fctry:retro or asks for a retro, a retrospective, lessons learned or how to improve the process.
---

# Hold a retro

Usage: `[<project id> | all] [<days>] [instructions...]`. Without a project, use the project whose repository holds the current directory. `all` looks at every project together, for what holds for the way of working in general. `<days>` is the period that ends today; 30 without it.

Use `project_list` to recognise an optional leading project id. Take a day count only in the argument position. Use the rest of the request to focus the investigation. Bring observations the user already gave into section 4 as human evidence, not measured figures.

A retro reads what fctry measured and recorded, asks the user what the records do not show, and ends in changes: a report alone improves nothing. You change no code, no gate file and no setting here; the only file you write is the record of section 6. Every finding leaves through one route of section 5, and only after the user's yes.

The improve loop is not replaced: an `Enforce: <class>` task (skill `skill://core/improve/SKILL.md`) turns one recurring mistake into an enforcer. A retro feeds that loop. Never write an enforcer here and never call `correction_rule`.

## 1. Set the scope

1. Call `project_list`. With an id, take that project; without, the project whose `repoPath` is the current directory or one of its parents. When none matches, show the projects and ask which one, or `all`. Keep the project's `id`, `repoPath` and `defaultBranch`.
2. With `all`, leave `project` out of every call below.
3. The period is the last `<days>` days. Keep its first day as `<from>` and today as `<date>`, both `YYYY-MM-DD` in UTC.
4. The knowledge base is enabled when you have a `knowledge_search` tool. Its space for this retro is `projects/<project id>`, with `all` it is `shared/process`. A project's space exists on its own. Before you write the first entry to `shared/process`, call `knowledge_spaces`; when it does not list that space, create it with `knowledge_space` (`id: "process"`, `title: "Process"`, `kind: "topic"`, `description: "How work runs in fctry across projects, and what the retros decided"`).
5. Find the last retro. For a project it is the newest file in `<repoPath>/docs/retros/`; the file names are dates. With `all` and the knowledge base enabled, call `knowledge_list` with `space: "shared/process"` and `folder: "retros"` and read the newest entry with `knowledge_get`. Keep its `## Numbers` and its `## Actions`. Nothing there: this is the first retro.

## 2. Read the records

| Call                                      | Keep                                                                                                                                                                                           |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stats_get` with `project` and `days`     | Every figure. A `null` means fewer than five cases: write `not measured` and draw no conclusion from it.                                                                                       |
| `correction_report` with `project`        | `due` (classes on two tasks without an enforcer), the classes without a `rule`, the classes with one, each `improveTaskId`.                                                                    |
| `correction_list` with `project`          | The rows dated in the period. Those of class `unclassified` nobody has looked at yet.                                                                                                          |
| `task_list` with `project` and no `limit` | The tasks whose `finished_at` or `updated_at` lies in the period. Mark the costly ones: `status` `needs_human`, `paused` or `cancelled`, `fix_rounds` of 2 or more, `red_rounds` of 2 or more. |

Then look closer at no more than eight marked tasks, the costliest first:

- `task_get`: the handovers (`summary`, `openQuestions`), the feedback, and the events `task.needs_human`, `task.paused` and `spec.criteria_changed`. It returns the newest 30 events; when `eventCount` is higher, page the older ones with `task_events` (`before` the oldest id you have);
- `review_get`: the blocker and major findings of each round;
- `gate_get`: the checks that failed.

An enforcer that leaks: for a class with a `rule` and a correction dated in the period, call `task_get` with its `improveTaskId`. A correction dated after that task's `finished_at` means the mistake came back in spite of the enforcer.

When no task changed in the period, say so and go on with section 4: the user's observations are then the only findings.

## 3. Find the patterns

A finding is one sentence, its evidence (two or more task ids, or one measured figure) and what it cost (fix rounds, waiting hours, an escalation). Drop what happened once, unless it ended in an escalation or a cancelled task.

| Lens              | Read                                                                                    | A finding looks like                                                         |
| ----------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Repeated mistakes | Unclassified corrections, review findings, the classes without a rule                   | The same rule was broken on B-12, B-15 and B-19.                             |
| Review            | `firstPassReviewRate`, `meanFixRounds`, findings by severity and topic                  | Two of three builds need a second round, mostly for missing tests.           |
| Gate              | `redRate` per check, `red_rounds`, review findings a tool could have caught             | `lint` is red in 40% of runs; nothing checks the migrations.                 |
| Specs             | Findings about scope or a misread goal, `spec.criteria_changed` events, `proofCoverage` | Criteria changed after the freeze on three tasks.                            |
| Waiting           | `stageTime` of the stages a human works, `medianPausedHours`, `pausesPerFinishedTask`   | A spec waits a median of 19 hours for approval.                              |
| Escalations       | `escalationRate`, the reasons of `task.needs_human`                                     | Four tasks stopped with the gate red after three rounds, all on one check.   |
| Missing knowledge | The same question in several handovers or decisions, a pitfall hit twice                | Three agents asked how to start the local database.                          |
| Last retro        | Each action of the last retro: was it done, and did its figure move                     | The `missing-test` enforcer is merged; `meanFixRounds` fell from 1.8 to 1.1. |

Keep at most seven findings, the costliest first. Keep up to three things that work well with their figure, so nobody changes them.

## 4. Ask the user

Show the scope and the period, the figures as a table (figure, value, value of the last retro when you have one), then the findings with their evidence and what works well. Ask the following questions that the user has not already answered, in one message, and wait for their reply:

1. What cost you the most time or attention in this period that is not listed?
2. What did you correct by hand that no review, gate or escalation recorded?
3. Which finding is wrong, or not worth acting on?

Add what the user names as findings with the evidence `human`. Drop the findings the user rejects and keep the reason.

## 5. Route each finding

Give every finding exactly one route, the first that fits. Show the list (finding, route, what you would do) and wait for the user's yes. A no drops the action; the finding stays in the record with `dropped: <reason>`.

| The finding is                                                                                 | Route            | Who acts                                                                                 |
| ---------------------------------------------------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------- |
| A mistake agents repeat that something mechanical could reject                                 | Correction class | You, below. fctry then proposes the improve task.                                        |
| A fact, a convention, a decision or a pitfall a later task needs and cannot read from the code | Knowledge entry  | You, below, when the knowledge base is enabled.                                          |
| Work in the repository: tooling, test setup, `AGENTS.md`, a refactoring that removes a trap    | Follow-up task   | You, below.                                                                              |
| A gate check that is missing, flaky, slow or red for no fault of the task                      | Recommendation   | The user runs `/fctry:gate <project id>`. Never edit `.fctry/gate.json`.                 |
| The model or effort of a stage, the harness, auto-launch, worktrees                            | Recommendation   | The user, on the fctry page `/settings/agents` or `/projects`. Name the value to set.    |
| A stage, a guard or an automated step the process lacks                                        | Recommendation   | The user, with a plugin: `/fctry:plugins`.                                               |
| A skill or a behaviour of fctry itself                                                         | Recommendation   | The user files an issue for fctry. Write the issue text for them; file nothing yourself. |

### Correction class

1. Classify each `unclassified` correction of the period with `correction_classify` (`id`, `class`). Take a class from `correction_report` when the correction broke the same rule; else a new kebab-case name that says which rule was broken (`missing-test`, not `review-finding`). Use `dismissed` only for a row the user called noise.
2. A mistake no correction holds yet (from the user, or a pattern you found): call `correction_add` once for each task it happened on, with `task`, `class`, `source: "retro"` and `note` (one or two sentences on the mistake and its correction). Without a task, give `project` instead.
3. Call `correction_report` again. A class in `due` with an `improveTaskId` has its `Enforce: <class>` task: fctry proposed it, the user starts it from the Maintain board. A class on one task only waits for its second occurrence.

### Knowledge entry

Only with the knowledge base enabled. Without it, list these findings in the report under `Not recorded` and say that the knowledge base is enabled on the fctry page `/plugins/knowledge`.

1. Read `skill://knowledge/ingest/SKILL.md` with `skill_read` and follow it for every entry: search first, change an existing entry instead of adding a second one, one topic per entry.
2. Space: `projects/<project id>` for what holds for this project. `shared/process` for what holds for every project; create it first as section 1 says.
3. `source` is `retro:<date>`. Tag an entry by its topic, not with `retro`.

### Follow-up task

Call `task_create` with `project`, `title`, `kind: "refine"` and

```json
{
  "ticket": {
    "source": "fctry:retro",
    "externalId": "<kebab-case words of the title>",
    "title": "<the title>",
    "body": "<the finding, its evidence, and what should be different afterwards>"
  }
}
```

A clear defect with a way to reproduce it takes `process: "core/fix"` instead of `kind`. With `all`, create the task in the project the user names. `existed: true` means an earlier retro created it and it is still open or done; do not create it again.

## 6. Record the retro

The record is this Markdown:

```markdown
# Retro <date>

## Period

<project id or "all projects">, <from> to <date>, <n> tasks finished.

## Numbers

| Figure | Value |
| ------ | ----- |

## Findings

- <finding>. Evidence: <task ids or figure>. Route: <route> (<class, entry id or task id>), or dropped: <reason>.

## Actions

- <what was done or recommended>, <its id or who acts>. By the next retro: <the figure or the fact that should have changed>.
```

1. For a project, write it to `<repoPath>/docs/retros/<date>.md` in the main checkout. When the file exists, a retro of today exists: add this one below it.
2. Format the file the way the repository formats Markdown, for example `prettier --write docs/retros/<date>.md` when it uses prettier. A file that fails the project's format check turns every task's gate red.
3. When the main checkout is on `defaultBranch`, offer to commit only this file with the message `Add the retro of <date>`; otherwise tell the user to commit it on `defaultBranch`. Push only when asked.
4. With the knowledge base enabled, also call `knowledge_add` with the space of section 1 (with `all`, create `shared/process` first as section 1 says), `folder: "retros"`, `title: "Retro <date>"`, `tags: ["retro"]`, `source: "retro:<date>"` and the record without its first heading as `body`. On `conflict` a retro of today exists: add this one with `knowledge_update` and `append`.
5. With `all` and no knowledge base, nothing keeps the record itself; the corrections and the tasks you created keep its results. Say so in the report.

## 7. Report

- The scope, the period and the figures.
- Each finding with its route and the id it led to: the class, the knowledge entry, the task.
- The recommendations as steps for the user, each with its command or page.
- What was dropped, with the reason.
- The path of the record, whether it is committed, and the id of its knowledge entry.
- When the next retro pays off: once five more tasks are finished. Below five cases fctry measures no rate.

Any fctry error: show `<code>: <message>` and every reason line.
