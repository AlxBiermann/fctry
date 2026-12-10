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

Where the types come from:

- `fctry plugin scaffold <id> --with server` copies `plugin-sdk.d.ts` into the plugin as
  `fctry-plugin-sdk.d.ts` beside a `jsconfig.json`; `npx -p typescript tsc -p jsconfig.json`
  checks the plugin against it.
- The published package ships it as `sdk/plugin-sdk.d.ts`, next to `bin/` and `plugins/`.
- In this repository, `pnpm exec tsc --noEmit -p packages/plugin-sdk` checks every
  `plugins/*/*.mjs` against the SDK and the SDK against `@fctry/core` (`conformance.ts`);
  `packages/engine/src/modules/plugins/guide.test.ts` fails when the guide leaves out a member
  of these types.
