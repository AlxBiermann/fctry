---
name: lookup
description: Find what the fctry knowledge base holds about a project, the user, the organisation or a topic. Use before planning or deciding in a fctry task, before asking the user something that may be recorded, and when asked what is known.
---

# Look something up in the knowledge base

Use the full question and any context supplied directly or through the calling skill. Respect the user's project or space restriction when searching and retrying. Answer the question, not just the keywords.

1. Call `knowledge_search` with `query`: two to four key words, not a sentence. Every word must occur, and a word also matches as the beginning of a longer one (`deploy` finds `deployment`). When you work on a fctry project, pass `project` with its id: the search then covers that project's space and every shared space. `space` limits it to one space instead.
2. No hit:
   - search again with fewer words, then with a synonym;
   - try the other language: entries may be German or English;
   - then browse: `knowledge_spaces` shows the spaces and their folders, `knowledge_list` with `space` (and `folder`) the entries in one.
3. When the result says `matched: "any"`, no entry holds every word and the hits hold at least one. Judge each by its title and snippet before you open it.
4. Read every hit you want to rely on in full with `knowledge_get` and its `id`. A snippet is not the entry.
5. Name the ids of the entries you relied on in your answer, and in the handover when you work a task.

## When an entry is wrong

When an entry contradicts the code, the code is right. Correct the entry with `knowledge_update` (`id` and the new `body`, or `append`) so the next reader is not misled. When two entries contradict each other, find out which one holds, correct the other and say so.

## When nothing is recorded

Say that the knowledge base holds nothing about it. Do not guess. When you then find the answer another way and a later task will need it, record it: read `skill://knowledge/ingest/SKILL.md` with `skill_read`.
