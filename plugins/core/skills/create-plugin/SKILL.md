---
name: create-plugin
description: Create, write, build or change a fctry plugin (processes, skills, gate checks, commands, jobs, settings, actions, hooks, views) and validate it. Use when asked to create, write, build, extend or fix a fctry plugin.
---

# Create a fctry plugin

Use this for any new plugin and for changes to an existing one. Everything you need is in one
guide; this skill only says where it is and in which order to work.

Keep the user's full request, including constraints passed by the plugins skill. Apply it when
choosing the scaffold parts and writing the plugin. Check the result against that request as
well as the guide; a valid scaffold alone does not deliver the requested behaviour.

1. Scaffold: `plugin_scaffold` with `id` and `with` (any of `process`, `server`, `ui`, `agent`), or
   `fctry plugin scaffold <id> --with server`. For a runtime, use `--with agent` and section 8.12. For an existing plugin, `plugin_get` with `id`
   gives its `path`.
2. Read the whole guide: `skill_read` with `uri: "skill://core/create-plugin/guide.md"`. It
   matches the installed fctry; the version of the main branch is at
   `https://alxbiermann.github.io/fctry/create-plugin.md`.
3. Write the plugin under `path`, starting from the guide's closest complete example.
4. Type-check with `npx -p typescript tsc -p jsconfig.json` in the plugin directory, then
   `plugin_validate` with `path` until it returns `ok: true`.
5. Enable it with `plugin_enable` when the guide says it needs no approval. Otherwise tell the
   human what it runs and ask them to approve it at `/plugins/<id>`; never approve it yourself.

Where things are:

- The guide: `skill://core/create-plugin/guide.md`, on disk
  `~/.fctry/run/skills/core/create-plugin/guide.md`.
- The SDK types: `fctry-plugin-sdk.d.ts`, which the scaffold writes into the plugin.
- Worked plugins: `plugins/notify`, `plugins/github`, `plugins/knowledge`, `plugins/sessions`
  beside `plugins/core` of the installed package; the guide says what each shows.
