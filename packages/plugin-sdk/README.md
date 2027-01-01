# @fctry/plugin-sdk

The types of a fctry plugin as one self-contained declaration file, `plugin-sdk.d.ts`, which
declares the module `@fctry/plugin-sdk`: the manifest, the API `server.mjs` gets, the UI host
`ui.mjs` elements get, and the records both see.

The reference for writing a plugin (manifest fields, every API member with its limits and
errors, approval, testing, troubleshooting and complete examples) is one guide:

- in this repository and in the installed package:
  `plugins/core/skills/create-plugin/guide.md`; to an agent over MCP:
  `skill://core/create-plugin/guide.md`;
- on the web: <https://alxbiermann.github.io/fctry/create-plugin.md>.

## Agent plugins

Run `fctry plugin scaffold lab --with agent` to generate a Pi preset with a model field.
Declare `agentRuntime` and use `fctry.agents.register` once. A `PluginAgentAdapter` supplies
an ACP or Pi argument array. A `PluginAgentProvider` implements its own transport and
returns an `AgentHandle` for each run. A task button can use `via: "agent"` to launch a
prompt with the role's selected runtime. See [launchers](../../plugins/core/skills/create-plugin/guide.md#55-launchers)
and [agent runtimes](../../plugins/core/skills/create-plugin/guide.md#812-agent-runtimes).

## Where the types come from

- `fctry plugin scaffold <id> --with server` copies `plugin-sdk.d.ts` into the plugin as
  `fctry-plugin-sdk.d.ts` beside a `jsconfig.json`; `npx -p typescript tsc -p jsconfig.json`
  checks the plugin against it.
- The published package ships it as `sdk/plugin-sdk.d.ts`, next to `bin/` and `plugins/`.
- In this repository, `pnpm exec tsc --noEmit -p packages/plugin-sdk` checks every
  `plugins/*/*.mjs` against the SDK and the SDK against `@fctry/core` (`conformance.ts`);
  `packages/engine/src/modules/plugins/guide.test.ts` fails when the guide leaves out a member
  of these types.
