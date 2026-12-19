---
name: knowledge
description: Search, browse and fill the fctry knowledge base. Use when the user runs /fctry:knowledge, asks what is known about a project, the organisation or themselves, or asks to remember, record or ingest a text, a file or a link.
---

# The fctry knowledge base

The knowledge base holds what earlier tasks, the user and ingested documents recorded: one space per fctry project (`projects/<project id>`) and shared spaces about the user, the organisation, projects without a repository and topics. Every entry is a Markdown file with an id like `projects/aletha/deploy/deploy-with-coolify`.

Usage: `[<sub-command> [arguments]] [instructions...]`. Without a sub-command, treat the full request as a question and run `search`.

Use all the text, including further lines. Apply the requested scope, filters and answer format. For `search` and `ingest`, carry the complete request into the helper skill, keeping instructions about what to do separate from the content to search or store.

| Sub-command                   | What to do                                                                                                                                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search <words>`              | Read `skill://knowledge/lookup/SKILL.md` with `skill_read` and follow it.                                                                                                                      |
| `ingest <file, link or text>` | Read `skill://knowledge/ingest/SKILL.md` with `skill_read` and follow it.                                                                                                                      |
| `show`                        | Call `knowledge_spaces`. Print the spaces grouped by kind (`repository`, `user`, `organisation`, `project`, `topic`): title, id and entry count, and under each its folders with their counts. |
| `list <space> [folder]`       | Call `knowledge_list` with `space` and `folder`. One line per entry: id, title, how long ago it changed.                                                                                       |
| `get <id>`                    | Call `knowledge_get` with `id`. Show the title, the tags, the source and the body.                                                                                                             |

Only a human deletes an entry or removes a space, on the Knowledge page of fctry. When the user asks you to delete one, say so and name the entry id.

## When the tools are missing

When you have no `knowledge_search` tool, the knowledge base plugin is disabled or not approved. Tell the user to enable it on the fctry page `/plugins/knowledge` and stop.
