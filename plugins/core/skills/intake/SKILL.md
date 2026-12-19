---
name: intake
description: Bring tickets, pull requests to review and dependency update pull requests into fctry as tasks. Use when the user runs /fctry:intake or asks to import work from an issue tracker or a code host into the factory.
---

# Bring work into fctry

Usage: `<what to bring in> [instructions...]`, for example `github issues labelled ready`, `PRs waiting for my review`, `dependabot PRs`, or a list of URLs.

Read the full request, including text after the last URL. Apply the user's project, filters, exclusions and limits before importing. If a sync would import more than requested, report that constraint instead of running it. Keep the user's instructions separate from the original ticket text.

fctry never talks to a tracker or a code host. You read them with your own tools (for example `gh`, a Linear or Jira MCP server, a browser) and write what you find into fctry. Read only; do not comment on, label or close anything at the source.

One exception: the optional `github` plugin reads the GitHub API itself. When `plugin_list` shows it as `enabled`, pull requests that wait for the user's review and Dependabot pull requests come in on their own; call `github_sync` to fetch them now, and do not create those tasks yourself. Everything else (issues, other trackers, Renovate) still goes through the steps below.

## 1. Find the project

Call `project_list` and pick the project whose `repoPath` is the current directory or contains it, or the one the user named. A ticket that belongs to a repository fctry does not know is skipped; list it at the end with `fctry project add <path>` as the next step.

## 2. Map each item to a task

| Item                                                       | Task                                                                |
| ---------------------------------------------------------- | ------------------------------------------------------------------- |
| A clear defect with a way to reproduce it (see below)      | `process: "core/fix"`, with `ticket`                                |
| A feature, a request, or a defect that is not clear        | `kind: "refine"`, with `ticket`                                     |
| A ticket whose body already holds a valid spec (see below) | `kind: "build"`, with `ticket` and `spec`                           |
| A pull request to review                                   | `kind: "review"`, with `ticket` and `input` of the review shape     |
| A dependency update pull request (Dependabot, Renovate)    | `kind: "maintain"`, with `ticket` and `input` of the maintain shape |

A clear defect says what is wrong and carries a way to see it: a stack trace, a failing CI job on the default branch, a security alert naming the affected package, or steps that show the bug. The fix agent reproduces it and writes the spec itself, without an interview. Anything that needs a decision first (what the correct behaviour is, a new feature, a change of design) goes to `refine`.

`title` is the ticket's or pull request's title.

`ticket` shape:

```json
{
  "source": "github:owner/repo#12",
  "url": "https://github.com/owner/repo/issues/12",
  "externalId": "12",
  "title": "Retry on timeout",
  "body": "<the ticket text as Markdown>",
  "labels": ["bug"]
}
```

`source` is free text naming where it came from (`github:owner/repo#12`, `linear:ABC-1`, `manual`); `externalId` is the item's id at the source. Always set both: `(project, source, externalId)` makes intake idempotent, so running it twice creates nothing new.

`input` of a review task:

```json
{
  "pr": {
    "number": 413,
    "url": "https://github.com/owner/repo/pull/413",
    "title": "Add retries",
    "author": "octocat",
    "headRef": "feature/retries",
    "baseRef": "main"
  }
}
```

`input` of a maintain task:

```json
{
  "pr": {
    "number": 420,
    "url": "https://github.com/owner/repo/pull/420",
    "headRef": "dependabot/npm_and_yarn/zod-4.1.0",
    "author": "dependabot[bot]"
  },
  "update": {
    "ecosystem": "npm",
    "package": "zod",
    "from": "4.0.5",
    "to": "4.1.0",
    "semver": "minor"
  }
}
```

`semver` is `patch`, `minor`, `major` or `unknown`.

A valid spec has, in this order, `## Goal` (not empty), `## Scope` and `## Proof criteria`, optionally followed by `## Decisions` and `## Glossary`. Every non-blank line of `## Proof criteria` is one of:

- ``- **P1** <claim>: `<command>` exits <code>``, optionally followed by `` and its output matches `<regex>` ``
- `- **P2** (screenshot) <claim>` or `- **P3** (video) <claim>`

When in doubt between `core/fix` and `refine`, or with no valid spec for `build`, use `refine`: the refine interview writes the spec.

## 3. Create the tasks

- One item: `task_create` with `project`, `kind` (or `process` for a fix), `title`, `ticket` and, as above, `spec` or `input`.
- Several items: `task_import` with `project` and `tasks`, one object per item with the same fields (without `project`).

A result with `existed: true` was already in fctry; count it, do not create it again.

After creating a build task, call `spec_get` with its `id`. When `valid` is false, show `problems` and ask the user whether to fix the spec with `spec_set` or to create a refine task instead.

After creating a maintain task, report the pull request's CI state with `pr_set`: `id`, `number`, `url`, `state: "open"` and `ci` (`passing`, `failing`, `pending` or `unknown`).

## 4. Report

One line per item: task id, title, and `new` or `already there`. Then the skipped items with the reason.
