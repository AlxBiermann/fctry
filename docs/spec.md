# fctry: local software factory

## Context

Build `fctry` from an empty repository (`/Users/alexanderbiermann/Develop/fctry`, only `.git/`): a local daemon with a web UI, an MCP server and a CLI through which coding agents and scripts delegate and track work across several projects. Work is organised in four areas (Review, Refine, Build, Maintain); Build is a Kanban of the agent's process with a card layout per column and a detail page showing ticket, spec, changes, validation gates and proofs. fctry has no model: external harnesses run the agents and bring tickets and pull requests in through their own tools. Validation follows Aletha (`../trellis`): deterministic gates, frozen proof criteria, an independent review, and a review-fix loop that escalates to a human after two reviews by default. UX, clarity and visual hierarchy are a primary requirement.

Decisions given by the owner: Node backend on TanStack Start; plugins are declarative and may also run JS inside the daemon and ship UI; paper and ink themes with a toggle; UI and skills in English. The main thread only orchestrates: implementation runs in parallel `task` subagents, and every wave is checked by subagents (code review and a design/UX check) before the next one starts.

## Verified facts the plan rests on

- Aletha stack to mirror: pnpm workspace, Node >= 24, ESM, TypeScript ~6 (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `allowImportingTsExtensions`, `noEmit`), zod ^4 `z.strictObject`, commander ^15, vitest ^5, ESLint ^10 + typescript-eslint, Prettier ^3.
- Aletha gate report: `✔ <id>` / `✖ <id>` then output and `fix:`; last line `gate: GREEN` or `gate: RED (<ids>)`. Review severities `blocker | major | minor | nit`; Aletha's resolution regex is `^(fixed|ticket:#[1-9]\d*|wontfix: \S.*)$`, fctry widens the ticket form to `ticket:\S+` because its ticket references are free text.
- Aletha tokens: `#000000 #ffffff #141414 #262626 #3d3d3d #8c8c8c #cfcfcf #f3f3f3 #e3e3e3 #bdbdbd #565656`, green `#2fd47c` / `#0a7340`, red `#ff5a3c` / `#c22e17`; Archivo variable (display `font-stretch:66%`, weight 800), Martian Mono (`font-stretch:80%`) for machine text only; radius 0, no shadows, no gradients, sentence case.
- MCP TypeScript SDK v2: `McpServer`, `registerTool(name, {description, inputSchema}, handler)` from `@modelcontextprotocol/server`; `StdioServerTransport` from `@modelcontextprotocol/server/stdio`; `createMcpHandler(factory)` returns a handler with `fetch(request): Promise<Response>` and `notify.resourcesChanged()`; `SkillCatalog.load(files, {prefix})`, `.attach(mcp)`, `.reload()` from `@modelcontextprotocol/server/ext/skills`; `SkillFiles = {list(dir), read(path)}`; a symlink is `unsupported` and drops its skill.
- Skills over MCP (SEP-2640) is Final but Claude Code, Cursor and OpenCode are not listed as supporting it, so skills must also be reachable through plain tools.
- Claude Code plugin: `skills/<dir>/SKILL.md` in a plugin named `fctry` runs as `/fctry:<dir>`; `.mcp.json` at the plugin root declares MCP servers.
- TanStack Start 1.x: server routes `createFileRoute(path)({ server: { handlers: { GET: ({request, params}) => Response } } })`; `createStart(() => ({ defaultSsr: false }))` in `src/start.ts`; Node build with the `nitro()` Vite plugin, started with `node .output/server/index.mjs`.
- herdr CLI: `workspace create --cwd PATH --label TEXT --no-focus` returns `.result.workspace.workspace_id` and `.result.root_pane.pane_id`; `agent start <name> --kind KIND --pane ID`; `agent prompt <name> <text>`; `agent get <name>`; `pane run <pane> <command>`; `pane wait-output <pane> --regex <pattern> --timeout MS`; `pane read <pane> --source recent-unwrapped --lines N`; `workspace close <id>`; agent names `[a-z][a-z0-9_-]{0,31}`; states `idle | working | blocked | done | unknown`; errors are JSON on stderr with exit 1.
- grill-with-docs: interview in rounds; a resolved term goes to `GLOSSARY.md` at once; an ADR under `docs/adr/` only when hard to reverse, surprising without context and a real trade-off; every other decision is lost with the conversation.
- `node:sqlite` is a release candidate in Node 24.15+.

## Design direction

### Tokens

Two themes on one semantic token set, set by `data-theme="paper" | "ink"` on `<html>`.

| Token | paper | ink | Use |
| --- | --- | --- | --- |
| `--bg` | `#ffffff` | `#000000` | page ground |
| `--surface` | `#f3f3f3` | `#141414` | cards, columns |
| `--surface-2` | `#e3e3e3` | `#262626` | caption bars, hover |
| `--line` | `#e3e3e3` | `#3d3d3d` | 1px rules |
| `--text` | `#000000` | `#ffffff` | primary text, 2px strong rules |
| `--text-quiet` | `#565656` | `#cfcfcf` | meta text |
| `--text-faint` | `#8c8c8c` | `#8c8c8c` | text >= 1.25rem or non-essential marks only |
| `--machine-bg` | `#141414` | `#141414` | gate, diff, transcript panels |
| `--machine-bar` | `#262626` | `#262626` | caption bar of a machine panel |
| `--machine-text` | `#cfcfcf` | `#cfcfcf` | machine text |
| `--go` | `#2fd47c` | `#2fd47c` | fills, lamps |
| `--go-text` | `#0a7340` | `#2fd47c` | green text on `--bg`/`--surface` |
| `--hold` | `#ff5a3c` | `#ff5a3c` | fills, lamps, attention bar |
| `--hold-text` | `#c22e17` | `#ff5a3c` | red text on `--bg`/`--surface` |
| `--nav-bg` | `#000000` | `#000000` | sidebar |
| `--nav-text` | `#ffffff` | `#ffffff` | sidebar text |
| `--diff-add` | `--go` at 12% on `--machine-bg` | same | ground of an added diff line |
| `--diff-del` | `--hold` at 12% on `--machine-bg` | same | ground of a removed diff line |
| `--backdrop` | `rgb(0 0 0 / 0.6)` | same | the page behind a dialog |

In the ink theme the sidebar is separated from the page by a 1px `--line` right border. Text on a `--go` or `--hold` fill is always `#000000`.

Colour rule, enforced in review of every view: green means green gate, proven, approved or merged; red means red check, held, needs a human or failed. Neither is used for decoration, selection, links or charts. A lit lamp that is neither is `--text`.

### Type

- Archivo variable, self-hosted. Display: `font-stretch: 66%`, weight 800, line-height 0.95, used only for the view title (2rem) and the task title on the detail page (2rem). Text: `font-stretch: 100%`.
- Martian Mono variable, self-hosted, `font-stretch: 80%`, ligatures off: only for machine text (task ids, branch names, commands, paths, check ids, verdict lines, diffs, transcripts). Never for labels or counts.
- Scale in rem: 0.75 (machine text), 0.8125 (meta), 0.9375 (card body, tables), 1.0625 (body), 1.25 (object title, weight 700), 2 (view title). No other sizes. One exception: the verdict line of the verdict bar is machine text at 1.25rem.
- Sentence case everywhere. No all-caps, no eyebrow label above a heading, no meta strings joined with middle dots, no arrow glyph on links or buttons.

### Layout

```
+-----------+----------------------------------------------------------------+
| fctry     | Build                            [aletha v]      [New task]    |
| [project] | 2 need you    5 in flight    12 merged in 7 days               |
|           +----------------------------------------------------------------+
| Home      | Needs you                                                      |
|           | |B-14  Retry on timeout    Review still requests changes after |
| Review  1 | |                          2 fix rounds            [Open]      |
| Refine  1 +--------+----------+------------+-----------+---------+---------+
| Build   2 | Ready 2| Building2| Validating1| Reviewing1| PR 2    | Merged  |
| Maintain  | card   | card     | lamp card  | findings  | pr card | row     |
|           | card   | card     |            |           | pr card | row     |
| Stats     |        |          |            |           |         | row     |
| Corrections|       |          |            |           |         |         |
| Plugins   |        |          |            |           |         |         |
| Projects  |        |          |            |           |         |         |
| Settings  |        |          |            |           |         |         |
| [theme]   |        |          |            |           |         |         |
+-----------+--------+----------+------------+-----------+---------+---------+
```

- Shell: CSS grid `13rem | minmax(0, 1fr)`; with the sidebar collapsed, `3.5rem | minmax(0, 1fr)`. Sidebar is fixed, the content column scrolls. Content padding `clamp(20px, 3vw, 48px)`. All content is left-aligned. The content column ends with a one-line footer above a 1px rule: the GitHub mark and `alxbiermann/fctry`, right-aligned, linking to the repository in a new tab.
- Long content never widens a page: prose, titles and paths wrap (`overflow-wrap: break-word` on `body`), also inside an unbroken run; machine output, diffs and tables keep their lines and scroll inside their own box; a one-line label truncates with an ellipsis; buttons and task ids keep their text. The dev pages `/dev/board`, `/dev/detail` and `/dev/admin` take `?stress=words` (a long sentence appended to free text) and `?stress=token` (a 160-character unbroken run in free text, names, paths and refs) to show a layout under long content.
- Sidebar order: mark `fctry`; project switcher (`All projects` or one project); `Home`; a 1px rule; `Review`, `Refine`, `Build`, `Maintain`; a 1px rule; `Stats`, `Corrections`, `Plugins`, `Projects`, then plugin views, then `Settings`, always the last link; theme toggle at the bottom. Each link: block, `border-left: 3px solid transparent`; current page: `border-left-color: var(--nav-text)`, weight 700. An area link shows one number on the right: the count of its tasks that need the human; no number when zero. Every link starts with a 20px icon drawn from straight 1.5px strokes and squares. A button beside the mark collapses the sidebar to a rail of these icons and expands it again (`Collapse sidebar`, `Expand sidebar`); the choice is kept in `localStorage` under `fctry.sidebar` and applied before the first paint. On the rail a link shows its icon with its name as tooltip, the count sits at the icon's top right, the project switcher shows `All` or the first two letters of the project, and the theme toggle stacks.
- The project switcher filters by name and project id, including on the icon rail. Arrow keys move through matches; Enter or a click chooses one. Escape closes the search without changing the project or leaving the current task.
- Below 900px the sidebar becomes a top bar with a `Menu` disclosure; board columns scroll horizontally with `scroll-snap-type: x mandatory`; the detail page's fact rail moves below the tab panel.

Task detail (`/build/B-14`):

```
+-----------+----------------------------------------------------------------+
| sidebar   | Build / B-14                                                   |
|           | Retry on timeout                               [Pause task]    |
|           | Ready - Building - Validating - Reviewing - PR - Merged        |
|           | [########## gate: RED (lint, proofs)   fix round 1 of 2 ####]  |
|           +-----------------------------------------------+----------------+
|           | Ticket  Spec  Changes  Gates  Proofs  Review  | project aletha |
|           | Activity                                      | branch  fctry/ |
|           | --------------------------------------------- | agent   claude |
|           | tab content                                   | started 2 h    |
|           |                                               | PR      none   |
+-----------+-----------------------------------------------+----------------+
```

- Grid `minmax(0, 1fr) | 18rem`; on the Changes tab the fact rail is left out and the tab takes the whole width. The stage line is a row of square nodes joined by a 2px line (Aletha's trail turned horizontal): passed stages filled `--text`, current stage a 2.3rem by 0.44rem bar, later stages hollow. The verdict bar is the single loudest element of the page.

### Hierarchy rules (binding for every view)

1. Each view answers one question first, in its top region: Home and every board start with `Needs you`; a detail page starts with the verdict bar. Nothing is placed above that region except the view title and the page actions.
2. At most three text levels per view: view title, object title, body. Everything else is `--text-quiet` meta at 0.8125rem.
3. Attention is expressed by position and a 4px `--hold` left bar, never by a filled red card.
4. A card shows only what decides the next action in its column (card anatomy below). Everything else lives on the detail page.
5. Depth is a surface step (`--bg`, `--surface`, `--surface-2`), never a shadow. One border weight for structure (1px `--line`), 2px `--text` only under table headers and on focus.
6. Machine output is shown on machine panels (`--machine-bg`) with a caption bar naming the command or file; prose never sits on a machine panel.
7. One primary action per view, top right, as a filled button (`--text` ground, `--bg` text, min-height 2.75rem, weight 700). Other frequent actions are text buttons with a 2px underline. Group exceptional actions in a labeled three-dot menu next to their task, agent, board, criterion or attachment. Escape closes the menu before it leaves the page.
8. The board is a readout: cards cannot be dragged. Stage changes come from guards and commands only.

### Signature element

The lamp board: each gate check is a 0.78em square lamp with a 1px border followed by its id in mono. States through `data-s`: `ok` (filled `--text`), `fail` (filled `--hold`, id in `--hold-text` / on machine panels `--hold`), `skip` (dashed `--text-faint` border), `wait` (hollow), `run` (hollow, 2px border). When the whole gate is green every `ok` lamp turns `--go`. The same component renders as a compact strip (lamps only, no ids) on Validating cards and Home, and on the Gates tab as one row per check: lamp, id in mono, state word, duration and a `Show output` text button. Everything around it stays quiet.

### Card anatomy per column

All cards: `--surface` ground, no radius, padding 0.75rem, and the same four parts in the same order.

1. Id line: task id (mono 0.75rem, `--text-quiet`), the pull request as a link (`#413`, mono) when there is one, and, when `All projects` is selected, the project name right-aligned.
2. Title: 0.9375rem, weight 700, max 2 lines. A title that only spells out a dependency update (`Bump vitest from 5.1.0 to 5.2.0`) is cut to the package and what follows the versions; the full title stays its accessible name and tooltip. Under the title of every update stands `5.1.0 to 5.2.0, minor`, with the package in mono before it when the title does not name it.
3. Lines: what decides the next action in the column (table below). What is normal stays silent: no zero counts, and no passing checks beside a fact to act on. A blocked card names the request or says where the agent needs input, a paused one the start of its handover, each at most 2 lines. A priority other than 2 closes the lines as quiet text (`Priority 1`).
4. Foot: one row on `--surface-2` with the state on the left and the next action on the right, or on the left without a state. The state is the agent's (mark, word, and the time in that state when a run reports it, one link to the run or activity), `No agent` in an agent stage without one, `Paused 2 h`, or `Needs you`. Further actions go into the three-dot menu `More actions for <id>`: a foot shows one text button besides the launch controls. A card without a state and an action has no foot.

The name of the agent is not on the card; it is the tooltip of its state and stands on the detail page. Template ids are in parentheses.

| Column | Template | Below the title |
| --- | --- | --- |
| Ready | `ready` | `3 proof criteria`; foot `Start agent` until a run starts |
| Building | `working` | `+120 −14 in 6 files` (a side without lines left out); elapsed time since stage entry unless the card is paused; when `fixRound > 0` `Fix round 1 of 2` |
| Validating | `gates` | compact lamp strip with the failed checks named beside it (`lint failed`, ids in mono); `2 of 3 proofs`; foot, while running, `Running <check id>` |
| Reviewing | `findings` | the severities found (`1 blocker, 2 major, 1 nit`) or `No findings`; `1 open, round 2 of 3` |
| PR | `pr` | one lamp per fact that stands between the pull request and its merge: `Merge conflicts` in the hold colour; the CI steps that are not passing (`test failing, e2e pending`) after a strip of one lamp per step, or `Checks failing`, `Checks pending`, `Checks unknown` without steps; `3 commits behind its base`; `2 comments to address` for the comments of the pull request; without such a fact `Checks passing`; foot the plugin actions of the stage |
| Merged | `done` | row, not a card: id, `3 h ago` and, right-aligned, `3 h lead` on the first line, the title below in at most 2 lines; the verb (`merged`) is in the column head and, visually hidden, before the age |
| Refine inbox, Review inbox | `ticket` | source string; first 120 characters of the ticket body; for a review task the title of the pull request, only when the card title does not already hold it, and the author |
| Refine grilling | `grill` | `7 decisions, 2 terms, 1 ADR`, or `No decision yet.` |
| Refine spec | `spec` | `Goal` first 120 characters; `3 proof criteria`; foot `Review spec` |
| Maintain inbox | `bump` | the facts of the `pr` card; foot `Start agent` first and the plugin actions (`Approve and merge` with herdr enabled) in the menu, the other way round once the update is ready to merge |

On `core/maintain` the `bump` and `pr` cards state the merge verdict: `Ready to merge` in the go colour exactly when `Mergeable only` keeps the update. Else they name what holds it back: the facts above, `Local gate failed` or `Local gate pending`, and unresolved feedback counted with the comments to address. When only a report is missing, `No CI steps reported`, `Mergeability not confirmed` or `Mergeability not reported` stands quiet below `Checks passing`. On Build and Fix unresolved feedback sends the task back to its agent stage and is not a comment of the pull request.

Maintain can group the filtered updates by ecosystem and package instead of stage, keeping each project's version change, stage and actions separate. `Mergeable only` is independent of grouping. It requires an active Inbox or Mergeable update, an open pull request with positive merge evidence, passing checks, no conflicts and no commits behind its base. Grouped cards stand under the title of their stage. The Mergeable stage alone records a local gate result, not a remote merge decision. Neither control authorizes a merge.

### Motion

Only state changes animate: lamp colour 120ms ease; verdict bar fill `transform: scaleX` 420ms `cubic-bezier(.2,.7,.1,1)` when the verdict changes; a card changing column moves with a FLIP transform of 180ms ease. `@media (prefers-reduced-motion: reduce)` sets `transition: none` on all three.

### Copy

Plain declarative sentences, actions named by what they do and kept identical through a flow: `Start agent`, `Resume agent`, `Pause task`, `Continue task`, `Send back to building`, `Override and advance to PR`, `Move task…`, `Cancel task`, `Approve spec`, `Post review`, `Approve and merge`, `Enable plugin`. Empty states give the next step: `Nothing needs you.`; `Ready is empty. Create a build task with "fctry task create --kind build" or approve a spec in Refine.`; `No gate has run. The gate starts when the task moves to Validating.` Errors state what happened and the fix: `herdr is not reachable. Start herdr, then launch again.` A failed action is one line in `--hold-text`, weight 700, with a 4px `--hold` left bar, the same on every page. Leaving a dialog is `Close`, leaving an inline form `Discard changes`; a destructive stop confirmation opens with focus on `Cancel`.

### Review of this direction against generic defaults

- Dashboard as a grid of big-number tiles was dropped: Home is an attention list and one in-flight table, because the question on Home is "what needs me", not "how much".
- One uniform Kanban card was dropped for per-column anatomy; the Merged column is a list of rows, not cards.
- Mono for small labels was dropped: mono marks machine text only, so the eye can separate what a machine said from what the UI says.
- Status pills in several colours were dropped: two signal colours, state otherwise told by position, lamps and words.

## Architecture

### Repository layout

```
package.json  pnpm-workspace.yaml  tsconfig.base.json  eslint.config.js  .prettierrc.json  .nvmrc  vitest.config.ts
packages/core/      @fctry/core     pure: zod schemas, ids, process engine, spec parser, gate report, stats maths, command definitions, plugin API types
packages/engine/    @fctry/engine   Node side: store, command handlers, git reader, gate runner, plugin host, agent manager, event bus
packages/mcp/       @fctry/mcp      builds an McpServer from the command definitions, prompts and the skill catalog
packages/cli/       @fctry/cli      bin `fctry`
apps/web/           @fctry/web      TanStack Start app: UI, /api/rpc, /api/events, /api/artifacts, /api/plugins, /mcp
plugins/core/                       built-in plugin: processes and skills
plugins/feature-map/                optional plugin shipped with fctry: user journeys, source coverage and driver verification
plugins/github/                     optional plugin shipped with fctry: the GitHub connector
plugins/github-security/            optional plugin shipped with fctry: dependency vulnerabilities and remediation through the GitHub connector
plugins/knowledge/                  optional plugin shipped with fctry: the knowledge base
tools/seed.mjs                      fills a throwaway FCTRY_HOME with demo data
tools/package.mjs                   builds the publishable npm package
```

- Copy Aletha's root config style: `"type": "module"`, `"engines": {"node": ">=24.15"}`, `packageManager` pnpm, the tsconfig flags listed above. `packages/*` run as `.ts` through Node type stripping (`exports: ./src/index.ts`, `bin: ./src/bin.ts`); `apps/web` is built by Vite.
- `@fctry/core` depends only on zod and never imports `node:*`. `@fctry/engine` depends on core. `@fctry/mcp` depends on core and `@modelcontextprotocol/server`. `@fctry/cli` depends on core and mcp, never on engine. `@fctry/web` depends on core, engine and mcp.
- Root scripts: `dev` (`pnpm --filter @fctry/web dev`), `build` (`pnpm --filter @fctry/web build`), `test` (`vitest run`), `typecheck` (`tsc --noEmit -p` each package), `lint`, `fctry` (`node packages/cli/src/bin.ts`).

### Runtime shape

One daemon process (the TanStack Start Node server) owns all state. The UI, the CLI and MCP all reach it through one command registry:

```mermaid
flowchart LR
  UI[Web UI] -->|POST /api/rpc/name| REG[Command registry]
  CLI[fctry CLI] -->|POST /api/rpc/name| REG
  AG[Agent, HTTP MCP] -->|/mcp| MCPS[McpServer]
  AG2[Agent, stdio] --> STDIO[fctry mcp] -->|POST /api/rpc/name| REG
  MCPS --> REG
  REG --> ENG[Engine services]
  ENG --> DB[(fctry.db)]
  ENG --> GIT[git in repos and worktrees]
  ENG --> HERDR[herdr CLI, optional]
  ENG --> PLUG[Plugin host]
  ENG -->|events| SSE[/api/events/] --> UI
```

- Do not add TanStack server functions: the UI calls `/api/rpc` through a typed client, so every surface shares one validation path.
- The engine is created once per process and stored on `globalThis.__fctryEngine` so Vite HMR in dev does not create a second store.
- Home directory `~/.fctry` (override with env `FCTRY_HOME`): `config.json`, `fctry.db`, `artifacts/<taskId>/<sha256>.<ext>`, `transcripts/<taskId>/<proofId>.txt`, `plugins/<id>/`, `harness/`, `run/daemon.json`, `run/skills/`, `logs/daemon.log`. fctry creates a new home and its directories with mode 0700 and its files (database, transcripts, artifacts, logs, plugin state and secrets, `config.json`) with mode 0600. At startup it restricts the database, logs, transcripts, artifacts and plugin state it finds wider (a `config.json` you wrote keeps its mode); it never changes the mode of an existing home, and leaves symlinks, hard links, other users' files and file systems without modes as they are, so restricting never stops the daemon. Only an attached artifact is refused when a link or another user's file sits where fctry would write it.
- `config.json` keys, each taking its default when missing: `port` (`4780`), `herdr: {enabled (false), client ("herdr")}`, `launchers` (the three defaults below), `projectDefaults` (`harness` (`"claude"`) plus `worktrees` and `autoLaunch`: the harness and settings `project.add` gives a new project; a change applies to projects added afterwards only), `reviewRounds` (`2`), `agents` (`{}`: the agent values for all projects, below), `updateCheck` (`true`: `release.status` asks `registry.npmjs.org` for the newest release, at most once a day).
- Settings → General sets `reviewRounds` for Build and Fix: a positive integer including the first review. A process patch can specialize the default. `projects.settings_json.reviewRounds` overrides it; `project.update` with `settings.reviewRounds: null` restores inheritance. The effective `maxFixRounds` is one less than the number of reviews.
- Agents: `agents` in `config.json` and in `projects.settings_json` map a process ref to `{guidance?: string, runtime?: {worker?, reviewer?}, harness?: {worker?, reviewer?}, stages?: {<stage id>: {<harness program>: {model?, effort?}}}}`. `harness` is the command each role's agent starts with; `stages` holds the model hints of agent stages, keyed by the program of a harness (`claude`, `codex`), each with a model, an effort or both. A project's values win over those of `config.json`: per role, and per stage and program. A process entry, a stage map or a role map left empty is dropped; an entry for a process not visible to the scope, or hints for a stage whose driver is not `agent`, is refused with `invalid_input`.
- A harness (`projects.harness`, `projectDefaults.harness`, a launcher's `harness`) is the command line that starts an agent: the program, then its arguments, split as a shell does without expansions (`'…'`, `"…"` with `\"` and `\\`, a backslash outside quotes), e.g. `codex --model o3`. A line with an open quote or without a program is refused with `invalid_input`. `tasks.agent_json.harness` records only the program.
- Per repository: `<repo>/.fctry/gate.json` and `<repo>/.fctry/plugins/<id>/`.
- The daemon binds `127.0.0.1` only, default port `4780`. Every `/api/*` and `/mcp` request with an `Origin` header whose host is not `127.0.0.1:<port>` or `localhost:<port>` is answered 403, and a `Host` header other than those two is answered 403.

### Identifiers and enums

- Project id: slug `^[a-z0-9]+(-[a-z0-9]+)*$`, default the repo directory name slugified.
- Task id: `<prefix>-<n>`; `prefix` is the process's `idPrefix` (1 to 3 uppercase letters); `n` counts per prefix from 1 (`meta` key `counter:<prefix>`).
- `kind`: `review | refine | build | maintain` or a plugin kind `^[a-z][a-z0-9-]*$`.
- `status`: `active | paused | needs_human | done | cancelled`. Status is independent of stage: a paused or escalated task stays in its column.
- Actor: `ui | cli | agent | plugin:<id> | system`. HTTP callers send header `x-fctry-actor: ui` or `cli`; a missing header is `cli`; MCP calls are always `agent`. "Human" means `ui` or `cli`. This is a visibility rule, not a security boundary: an agent can shell out to the CLI, and every event records its actor.
- Change key: `sha256` over the output of `git diff --no-color --no-ext-diff <merge-base>` run in the worktree, followed by one line `<path>\t<git hash-object>` per path of `git ls-files --others --exclude-standard`, sorted. `<merge-base>` is `git merge-base <baseRef> HEAD`. A task without a worktree has change key `null` and every guard that needs one fails with `task has no worktree`.

### Store

`packages/engine/src/store/`: `node:sqlite` `DatabaseSync` with `PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON`. Migrations are numbered SQL files in `packages/engine/migrations/` applied in order inside a transaction and tracked with `PRAGMA user_version`. No ORM: prepared statements, rows parsed with core zod schemas. Timestamps are ISO 8601 UTC strings.

Tables (first migration):

| Table | Columns |
| --- | --- |
| `meta` | `key PK, value` |
| `projects` | `id PK, name, repo_path UNIQUE, default_branch, harness, settings_json, created_at` |
| `tasks` | `id PK, project_id FK, kind, process_id, stage, status, title, priority INTEGER DEFAULT 2, ticket_json, input_json, spec_md, spec_frozen_hash, spec_frozen_at, worktree_path, branch, base_ref, pr_json, agent_json, fix_rounds INTEGER DEFAULT 0, red_rounds INTEGER DEFAULT 0, last_red_hash, needs_human_reason, parent_task_id, created_at, updated_at, started_at, finished_at, automation_held INTEGER DEFAULT 0` |
| `events` | `id INTEGER PK AUTOINCREMENT, ts, project_id, task_id, type, actor, data_json` |
| `sessions` | `id PK, task_id, role, agent_label, harness, cwd, started_at, ended_at, end_reason` |
| `handovers` | `id PK, task_id, session_id, by, created_at, body_json, git_json, consumed_at` |
| `gate_runs` | `id PK, task_id, trigger, started_at, finished_at, change_key, head, config_sha, green INTEGER, checks_json, report` |
| `proofs` | `id PK, task_id, criterion_id, kind, claim, command, expect_exit, expect_output, exit_code, passed INTEGER, transcript_path, artifact_path, mime, caption, change_key, created_at` |
| `reviews` | `id PK, task_id, round INTEGER, session_id, reviewer, verdict, change_key, findings_json, created_at` |
| `feedback` | `id PK, task_id, source, body, file, line INTEGER, created_at, resolved_at` |
| `decisions` | `id PK, task_id, kind, question, answer, ref, created_at` |
| `corrections` | `id PK, date, project_id, task_id, class, source, note, rule` |
| `errors` | `id PK, ts, project_id, task_id, source, message, detail, resolved_at` |
| `plugins` | `id PK, scope, project_id, path, version, enabled INTEGER, approved INTEGER, state, error, loaded_at` |
| `plugin_kv` | `plugin_id, key, value_json, PRIMARY KEY (plugin_id, key)` |

`projects.settings_json`: `{worktrees: boolean (default true), autoLaunch: {reviewer: boolean (default true), worker: boolean (default false)}, agents: (default {}, see Agents), gate?: GateConfig}`. `tasks.agent_json`: `{label, harness, herdrName?, herdrWorkspace?, herdrPane?, state?}`.

Event types (closed list in core): `project.added`, `project.removed`, `task.created`, `task.started`, `task.stage_changed`, `task.status_changed`, `task.paused`, `task.continued`, `task.needs_human`, `task.resolved`, `task.overridden`, `task.cancelled`, `task.reopened`, `task.note`, `spec.updated`, `spec.frozen`, `spec.criteria_changed`, `decision.added`, `gate.started`, `gate.check_finished`, `gate.finished`, `proof.recorded`, `proof.removed`, `review.submitted`, `finding.resolved`, `feedback.added`, `pr.updated`, `session.started`, `session.ended`, `agent.state_changed`, `agent.model_changed`, `plugin.loaded`, `plugin.error`, `plugin.event`, `correction.added`, `error.reported`. Every state change writes its event in the same transaction as the change. `plugin.event` carries what a plugin emitted (`fctry.emit`): `{pluginId, name: "<pluginId>.<name>", data, depth}`; plugins listen for it by its name (`github.synced`), which never starts with a core namespace (`task`, `gate`, ...).

Signals (closed list in core): `task.opened` (a person opened a task's page) and `board.opened` (a person opened a board). The web app sends them with `signal.send`; they are not stored, reach only the `onSignal` listeners of the loaded plugins (a project plugin hears its project and boards of every project), at most once per minute per plugin, signal and task (or board: project and process), and `signal.send` answers `{delivered}`, the number of plugins that got it.

### Processes

A process is JSON validated by `processSchema` (core, strict):

```json
{
  "schema": 1,
  "id": "build",
  "kind": "build",
  "title": "Build",
  "idPrefix": "B",
  "worktree": "branch",
  "limits": { "maxFixRounds": 1, "maxRedRounds": 3 },
  "detailTabs": ["ticket", "spec", "changes", "gates", "proofs", "review", "activity"],
  "stages": [
    { "id": "ready", "title": "Ready", "card": "ready", "skill": null, "driver": "human" },
    { "id": "building", "title": "Building", "card": "working", "skill": "core/build", "driver": "agent" },
    { "id": "validating", "title": "Validating", "card": "gates", "skill": "core/validate", "driver": "system" },
    { "id": "reviewing", "title": "Reviewing", "card": "findings", "skill": "core/review", "driver": "agent", "role": "reviewer" },
    { "id": "pr", "title": "PR", "card": "pr", "skill": "core/ship", "driver": "agent" },
    { "id": "merged", "title": "Merged", "card": "done", "skill": null, "terminal": true }
  ],
  "transitions": [
    { "from": "ready", "to": "building", "guards": ["spec.frozen"] },
    { "from": "building", "to": "validating", "guards": ["worktree.present"] },
    { "from": "validating", "to": "reviewing", "guards": ["gate.green", "proofs.complete"] },
    { "from": "validating", "to": "building", "guards": [] },
    { "from": "reviewing", "to": "pr", "guards": ["review.approved"] },
    { "from": "reviewing", "to": "building", "guards": [] },
    { "from": "pr", "to": "building", "guards": ["feedback.open"] },
    { "from": "pr", "to": "merged", "guards": ["pr.merged"] }
  ]
}
```

- A process is addressed as `<pluginId>/<id>` (`core/build`). `worktree`: `branch` (daemon creates branch `fctry/<task-id-lowercase>-<title-slug-max-40>` from the default branch), `detached` (worktree at the default branch, the skill checks out the PR head) or `none`.
- `driver` says who moves the task out of the stage: `human`, `agent` or `system`. It decides whether a task counts as "in flight" (`agent`, `system`) or as waiting.
- Built-in guards (core, pure over a loaded task context): `spec.valid`, `spec.frozen`, `worktree.present`, `gate.green` (latest gate run is green and its change key equals the current one), `proofs.complete` (every frozen criterion has a passing proof at the current change key), `review.submitted`, `review.approved` (latest review has verdict `approve`, its change key is current, every blocker and major finding of every round has a resolution), `feedback.open`, `feedback.none`, `pr.open`, `pr.merged`, `actor.human`, `correction.ruled`. A failed guard returns `{ok: false, reason}` with a one-sentence reason shown verbatim in UI and tool errors. Plugin guards are named `<pluginId>:<id>`.
- `task.advance {id, to?}`: without `to` it takes the first transition from the current stage in file order whose guards all pass; with `to` it requires that transition and returns error `guard_failed` listing every failed reason. Entering a `terminal` stage sets status `done` and `finished_at`. Entering a terminal stage or cancelling a task runs `git worktree remove <path>` without `--force`; when git refuses because the worktree is dirty, the worktree stays and a `task.note` event says so. The branch is never deleted.

Built-in processes in `plugins/core/processes/`:

| Process | Prefix | Worktree | Stages (card) | Transitions and guards |
| --- | --- | --- | --- | --- |
| `core/build` | `B` | `branch` | as above | as above |
| `core/refine` | `F` | `none` | `inbox` (`ticket`, human), `grilling` (`grill`, agent, skill `core/refine`), `spec` (`spec`, human), `approved` (`done`, terminal) | inbox to grilling: none; grilling to spec: `spec.valid`; spec to grilling: `actor.human`; spec to approved: `spec.valid`, `actor.human` |
| `core/review` | `R` | `detached` | `inbox` (`ticket`, human), `reviewing` (`working`, agent, role `reviewer`, skill `core/review-pr`), `triage` (`findings`, human), `posting` (`working`, agent, skill `core/post-review`), `posted` (`done`, terminal) | inbox to reviewing: none; reviewing to triage: `review.submitted`; triage to posting: `actor.human`; posting to posted: none |
| `core/maintain` | `M` | `detached` | `inbox` (`bump`, human), `working` (`working`, agent, skill `core/maintain`), `validating` (`gates`, system), `ready` (`pr`, human), `merged` (`done`, terminal) | inbox to working: none; working to validating: `worktree.present`; validating to ready: `gate.green`; validating to working: none; inbox to merged, ready to merged: `pr.merged` |
| `core/improve` | `I` | `branch` | `proposed` (`ticket`, human), `working` (`working`, agent, skill `core/improve`), `validating` (`gates`, system), `enforced` (`done`, terminal) | proposed to working: none; working to validating: `worktree.present`; validating to enforced: `gate.green`, `correction.ruled`; validating to working: none |

`core/improve` has kind `maintain`. An area view with more than one process shows a group of toggle buttons with the process titles (`Maintain`, `Improve`) above the board, drawn like the tabs: text with a 3px underline on the selected one.

Detail tabs: refine `["ticket", "decisions", "spec", "activity"]`; review `["ticket", "changes", "review", "activity"]`; maintain and improve `["ticket", "changes", "gates", "activity"]`.

Side effects of transitions (engine, `packages/engine/src/flow.ts`):

- Approving a refine task (`spec` to `approved`) creates a `core/build` task in `ready` with the same project, title, ticket and spec and `parent_task_id` set to the refine task.
- Entering any stage with driver `system` starts a gate run (trigger `stage`).
- Removing a passing proof of a criterion or changing frozen criteria invalidates a previous green gate without rewriting its history. Validation runs again before advancing. An approval during a gate rerun waits for the result, including across a pause or daemon restart. Advancing from review requires an approval from this visit, every required finding answered and both the gate and approval covering the current change. A stale approval on a current green gate needs a new review. A red, interrupted or stale gate after approval needs a human. A red gate that failed only `proofs` may be retried after a criteria change even when no worktree files changed.
- Gate finished while the stage has driver `system`: green and the forward transition's guards pass: advance forward. Otherwise advance back to the agent stage and `red_rounds += 1`; when `red_rounds >= limits.maxRedRounds` or the normalised report hash (durations and clock times replaced by `<t>`) equals `last_red_hash`, set status `needs_human` with reason `Gate is still red after <n> rounds: <ids>` or `Gate report did not change between rounds: <ids>`.
- `review.submit` on `core/build` in `reviewing`: verdict `approve` advances to `pr` once `review.approved` holds. Verdict `changes-requested`: let `c` be the number of `changes-requested` reviews of this task since the last `task.resolved`, `task.overridden`, `task.reopened` or `feedback.added` event, this one included. `c <= limits.maxFixRounds`: `fix_rounds = c`, advance to `building`. `c > limits.maxFixRounds`: status `needs_human`, reason `Review still requests changes after <c> review rounds`. With the default limit a task gets review, fix, review and then a human.
- `feedback.add` on a task in `pr`: advance to `building`, set `fix_rounds = 0`, `red_rounds = 0`. The task then runs the full loop again.
- `pr.set` with `state: "merged"` advances to the terminal stage when that transition exists from the current stage.
- `task.resolve {id, action, note}` (human only, status `needs_human`): `retry` sets status `active`, stage to the process's first agent-driven stage at or before the current one, `red_rounds = 0`, `fix_rounds = limits.maxFixRounds - 1`, and stores `note` as feedback with source `human`; `override` advances along the forward transition ignoring guards and records the note; `cancel` sets status `cancelled`.

- `task.override {id, stage?, status?, mode?, note?, handover?, expected?}` (human only): **Move task…** sets a stage or status from any state without a transition or guard check. A stage alone implies `active` or `done` for a terminal stage. A status alone keeps the stage when compatible, otherwise selects the first compatible stage. `expected: {stage, status, automationHeld}` rejects a stale choice. The change ends open sessions, resets rounds and records both states, mode and optional reason in `task.overridden`. A pause uses `handover` or a neutral summary, never the audit reason.
  - `move` (default) does not dispatch an agent, run a gate or create a build. Active tasks keep `automation_held` across restarts until an explicit start, continuation or transition.
  - `continue` activates the destination under its normal launch settings. A system stage prepares its worktree and runs a new gate; a gate from before the move cannot settle this visit. A terminal refine move creates the build only if it does not exist. Other inactive destinations accept only `move`.

### Specs, proofs, gates, reviews

Spec (`tasks.spec_md`, Markdown) parsed by `parseSpec` in core. Required sections in order: `## Goal`, `## Scope`, `## Proof criteria`; optional `## Decisions`, `## Glossary`. Each line in `## Proof criteria` must match one of:

- `- **P<n>** <claim>: \`<command>\` exits <code>` optionally followed by ` and its output matches \`<regex>\``
- `- **P<n>** (screenshot) <claim>` or `- **P<n>** (video) <claim>`

Any other non-blank line in that section makes the spec invalid with `Proof criteria line <n>: <text>`. Ids must be unique. `spec.valid` needs a non-empty Goal and at least one criterion. `spec.freeze` stores `sha256` of the criteria section (LF endings, trimmed); `task.start` on a `ready` build task freezes automatically. After freezing, `spec.set` with a different criteria section is refused with `Proof criteria are frozen` unless a human passes `criteriaChanged: "<reason>"`, which re-freezes and writes `spec.criteria_changed`. A frozen spec must stay valid: `spec.set` refuses an invalid one with `The spec is not valid.` and its problems, and a frozen spec that is invalid all the same fails the gate's `proofs` check and the `proofs.complete` guard instead of counting as a spec without criteria.

`fctry gate init <project>` asks for `repo` (the main checkout's `.fctry/gate.json`) or `user` (only this project's `settings.gate` in the user's fctry home). Initialization never replaces an existing gate. `gate.config` returns the effective scope and path (`null` for user). A user gate takes precedence until `project.update` sets `settings.gate` to `null`. Neither reads the task worktree. Both scopes use the same configuration:

```json
{ "schema": 1, "budgetSeconds": 600, "checks": [ { "id": "lint", "run": "pnpm lint", "fix": "pnpm lint --fix", "files": ["src/**"] } ] }
```

`id` matches `^[a-z0-9]+(-[a-z0-9]+)*$`; `fix` and `files` are optional; globs allow `*`, `?`, `**`. A missing file means no project checks; an invalid file makes every gate run red with the single failed check `gate-config` and the parse errors as lines.

Gate run (`packages/engine/src/gate/`), one at a time per task (a second request while one runs returns the running run):

1. Compute the change key and changed files. Checks in order: project checks, manifest checks of enabled plugins (`<pluginId>:<id>`), in-process plugin checks, then the built-in `proofs`.
2. A project or manifest check runs as `spawn(run, {shell: true, cwd: worktree})` with env `NO_COLOR=1 FORCE_COLOR=0 CI=1 FCTRY_GATE=1 FCTRY_TASK=<id>` and without `GH_TOKEN`, `GITHUB_TOKEN`, `NPM_TOKEN`, `SSH_AUTH_SOCK` and every variable matching `/_(TOKEN|SECRET|PASSWORD)$/`. Exit 0 is `pass`, anything else `fail`. A check with `files` and no changed file matching is `skip` with reason `no changed file matches`. The last 200 output lines are kept.
3. `proofs`: for every frozen command criterion run its command the same way, write the transcript to `transcripts/<taskId>/<proofId>.txt`, and store a proof row; it passes when the exit code equals the expected one and, when a regex is given, it matches the ANSI-stripped transcript (flag `m`). A screenshot or video criterion passes when a proof row of that kind exists at the current change key. Tasks without a spec skip `proofs` with reason `task has no proof criteria`.
4. Checks run sequentially. When `budgetSeconds` is exceeded the running check is killed and it and all later checks are `fail` with the line `not run: gate budget of <n> s exceeded`.
5. Report text: `✔ <id>` for pass and skip, `✖ <id>` followed by its lines and `fix: <text>` for fail; last line `gate: GREEN` or `gate: RED (<ids>)`. Each finished check emits `gate.check_finished` so the lamps update live.

Proof artifacts: `proof.attach {id, criterion?, kind, path, caption?}` copies the file at `path` into `artifacts/<taskId>/<sha256>.<ext>`; allowed extensions `png jpg jpeg webp gif` for `screenshot`, `mp4 webm mov` for `video`, at most 200 MB; anything else is `invalid_input`. A missing file is `not_found`.

Review record: `review.submit {id, sessionId, verdict, findings}` with `verdict: "approve" | "changes-requested"` and findings `{severity: "blocker"|"major"|"minor"|"nit", file, line: number|null, summary}`. Rules: `changes-requested` needs at least one finding; `approve` must not carry a blocker or major; `sessionId` must name an open session of this task with role `reviewer` that was started after the task last entered its current stage, else `forbidden_actor` with `The author does not review its own work`. A session has one role for its lifetime, so a worker session can never submit a review. Finding ids are `R<round>-F<n>`. `review.resolve {id, finding, resolution}` accepts `^(fixed|ticket:\S+|wontfix: \S.*)$`. For `core/review` tasks the same record holds the PR findings, and `review.select {id, findings: [{id, post}]}` stores which ones the human wants posted.

### Sessions, pause, continue

- `task.start {id, role?, agent?: {label, harness}, cwd?}`: role defaults to the current stage's `role` or `worker`. Refused with `conflict` when status is `paused` (`Task is paused. Use continue.`), `done` or `cancelled`. From a human-driven first stage it first advances (`ready` to `building`, `inbox` to the next stage). It creates the worktree when the process wants one and none exists: `git -C <repo> worktree add [-b <branch> | --detach] <dirname(repo)>/<basename(repo)>-worktrees/<taskId> <default_branch>`; a git failure is returned as `conflict` with git's stderr. It ends any open session of the same role with `end_reason: "replaced"`, opens a session and returns the brief.
- Brief (also returned by `task.continue`): `{task: {id, kind, process, stage, status, title, fixRound, redRound, project: {id, repoPath, defaultBranch}, worktree: {path, branch, baseRef} | null, ticket, spec, criteria, pr, input}, role, sessionId, skill: {uri, name} | null, handover | null, feedback: [...open feedback and unresolved findings], gate: {green, failed: [ids], report} | null, next: "<one sentence>"}`. `next` is produced per stage and state, for example `Fix the findings of review round 1, then advance to validating.`
- The optional `brief.guidance` carries working preferences for the process (up to 1,000 characters). A project can replace the default. Clearing its entry restores inheritance. These preferences stay subordinate to task-specific instructions, human decisions, guards and stage scope.
- The brief also has `notes: [{plugin, text}]`: one instruction per enabled plugin that registered a brief note (`fctry.brief.register`), in registration order. A note function that throws or takes over 2 s is left out and written to `errors` with source `plugin:<id>`.
- The brief also has `run`: the model hints of the current stage (project over `config.json`, per program), `{<program>: {model?, effort?}}`, or null when the stage has none or no skill. The `start` skill tells an agent whose harness has an entry to work the stage in a subagent on that model and effort when it can, and on its own model otherwise. The managed runtime can report its own model and effort, not whether a subagent followed the hint.
- `task.pause {id?, cwd?, sessionId?, handover: {summary, done: string[], next: string[], openQuestions: string[], files: string[]}}`: resolves the task by `id`, else by the task whose `worktree_path` is a prefix of `cwd`, else `not_found` with `No task for this directory. Pass the task id.` Only status `active` can pause. It stores the handover with a git snapshot `{branch, head, dirty}` from the worktree (null without one), ends open sessions with `end_reason: "paused"`, sets status `paused`. The stage does not change.
- `task.continue {id, role?, agent?}`: status `paused` becomes `active` and the latest handover is returned and marked consumed. Status `active` is also accepted: if a gate or human decision continued without an agent, the next session picks up the outstanding handover. Otherwise the brief has `handover: null` and `next` begins `No handover was left. Inspect the worktree first.` Status `needs_human`, `done`, `cancelled` are refused with `conflict`.
- `task.wait {id, sinceEvent, timeoutMs}` (`timeoutMs <= 50000`) returns the task's events after `sinceEvent` as soon as one exists, or an empty list at the timeout. `gate.get {id, wait: true}` does the same for the running gate.
- A task in an agent-driven stage with status `active`, no event for 30 minutes and no live run is reported with `stale: true`; cards show `No agent` and the action `Resume agent` in their foot. A card and `task.get` also carry `agentAttached`: in an agent stage, whether an agent holds an open session in the role of the stage or has a live run (`agent` names the last agent, also after its session ended).

### Command registry

`packages/core/src/commands/`: one file per group exporting definitions `{name, description, input: ZodType, output: ZodType, mcp: boolean, human?: true, positional?: string[]}`. `packages/engine/src/handlers/` maps each name to `(input, ctx: {actor, engine}) => result`. A test asserts both key sets are equal.

| Group | Commands (`*` = not exposed as MCP tool) |
| --- | --- |
| project | `project.list`, `project.browse* {path?, hidden?}` (humans only; immediate subfolders, starting at the user's home by default), `project.add {path, id?, name?, defaultBranch?, harness?}` (harness and settings from `config.json` `projectDefaults`), `project.get`, `project.update*`, `project.remove` (refused with `conflict` and `Project has <n> open tasks. Cancel them first.` while it has tasks with status `active`, `paused` or `needs_human`; otherwise deletes the project's rows and never touches the repository) |
| task | `task.create {project, process?, kind?, title, ticket?, spec?, input?, priority?}`, `task.import {project, tasks: [...]}`, `task.list {project?, kind?, process?, stage?, status?}`, `task.get`, `task.start`, `task.advance`, `task.pause`, `task.continue`, `task.wait`, `task.update {id, title?, priority?, ticket?, input?, worktree?: {path?, branch?, baseRef?}}`, `task.note {id, text}`, `task.resolve*`, `task.override*`, `task.cancel*`, `task.reopen*` |
| spec | `spec.get`, `spec.set {id, markdown, criteriaChanged?}`, `spec.remove-criterion* {id, criterion, reason?, baseHash?, proofIds?}`, `spec.freeze`, `decision.add {id, kind: "decision"\|"term"\|"adr", question?, answer, ref?}`, `decision.ask {id, question, recommended?}`, `decision.answer* {id, decisionId, answer}`, `decision.list` |
| gate | `gate.run {id}`, `gate.get {id, run?, wait?}`, `gate.config {project}`, `gate.init* {project, scope, config}` (humans only) |
| proof | `proof.run {id, criterion}`, `proof.attach`, `proof.remove* {id, proof, reason?}`, `proof.list` |
| review | `review.submit`, `review.resolve`, `review.get`, `review.select*` |
| feedback | `feedback.add {id, items: [{source, body, file?, line?}]}`, `feedback.resolve {id, feedback}` |
| pr | `pr.set {id, number, url, state: "open"\|"merged"\|"closed", ci?: "passing"\|"failing"\|"pending"\|"unknown", comments?: number, checks?: [{name, state, url?}], conflicts?: boolean, behind?: number, mergeable?: boolean, ifPr?: TaskPr\|null}`; `checks` are the CI steps behind `ci` (unique names, the states of `ci`, `url` the page of the run), `behind` the commits the base is ahead. Omitted fields keep their values for the same pull request except that a new health report must reconfirm `mergeable`. Report `true` only for an open, non-draft pull request the host confirms is mergeable, with complete CI and branch facts. Pass the previous `pr` as `ifPr` (null if none) to leave a finished task or a newer report unchanged. The fact rail of the detail page lists the CI state, every step with its state (linked to `url`), `Merge conflicts` and `Stale: 3 commits behind its base` |
| diff | `diff.files* {id}`, `diff.file* {id, path}` |
| plugin | `plugin.list`, `plugin.get`, `plugin.add {path, scope?: "global"\|"project", project?}`, `plugin.scaffold {id, scope?, project?, with?: ("skill"\|"process"\|"server"\|"ui")[]}`, `plugin.validate {path}`, `plugin.enable`, `plugin.disable`, `plugin.reload`, `plugin.remove`, `plugin.action* {plugin, action, task?, project?}` (`task` for a task action, `project` only for a board action), `plugin.approve*`, `signal.send* {name: "task.opened"\|"board.opened", task?, area?, project?, process?}` |
| skill | `skill.list`, `skill.read {uri}` |
| improve | `correction.add {project?, task?, class?, source, note}`, `correction.list`, `correction.classify {id, class}`, `correction.report`, `correction.rule {class, rule}`, `error.report {task?, message, detail?}`, `error.list*`, `error.resolve*` |
| view | `dashboard.get*`, `board.get* {area, project?, process?}`, `stats.get {project?, days?}` |
| agent | `agent.list* {project?, id?}`, `agent.start* {id, launcher?, steering?}`, `agent.resume* {id, runId?, pausedStage?, steering?}`, `agent.inspect*`, `agent.interrupt*`, `agent.pause*`, `agent.stop*` take `{id, runId?}`; `agent.prompt*`, `agent.steer*`, `agent.follow-up*` also take `message`; `agent.respond* {id, runId, requestId, optionId}`, `agent.answer* {id, runId, requestId, answers}`, `agent.detach* {id, runId}` |
| t3 | `t3.status*`, `t3.connect* {endpoint}`, `t3.check*`, `t3.disconnect*` |
| herdr | `herdr.status*`, `herdr.launch* {id, launcher?}`, `herdr.focus* {id, runId?}` |
| settings | `settings.get*`, `settings.set* {port?, herdr?: {enabled?, client?}, launchers?, projectDefaults?: {harness?, worktrees?, autoLaunch?: {reviewer?, worker?}}, agents?: {<process>: entry \| null}, updateCheck?}` (a key left out keeps its value; an agents entry replaces that process's, null removes it), `settings.agents* {project?}` (the processes visible to the scope with their stages as `{id, title, driver, role, skill}`, `defaults` from `config.json`, `overrides` of the project or null) |
| release | `release.status* {force?}` (`{current, latest, updateAvailable, checkedAt, checking}`; asks the npm registry at most once a day, at once with `force`; nothing while `updateCheck` is off) |

- A task's `process` defaults from `kind`: the first enabled process of that kind for the project (`core/*` first).
- `ticket`: `{source, url?, externalId?, title, body, labels?: string[]}`; `source` is free text such as `github:owner/repo#12`, `linear:ABC-1` or `manual`. `task.create` and `task.import` skip a ticket whose `(project, source, externalId)` already exists on a non-cancelled task and return it as `{id, existed: true}`, so intake scripts are idempotent.
- On `core/refine`, `input.interview: "batch"` asks the skill to group independent questions. On `core/build`, `input.manualStart: true` skips the first automatic dispatch in Ready, including after spec edits. It leaves downstream gates and role transitions unchanged.
- `task.get` includes `hasDecisions: true` when the task has decision records. The Decisions tab and links to unanswered questions work even if the process omits that tab. A human answer emits `decision.answered`. The agent can wait for it with `task.wait` and read it by ID with `decision.list`.
- `input` for `core/review`: `{pr: {number, url, title, author, headRef, baseRef}}`; for `core/maintain`: `{pr: {number, url, headRef, author}, update: {ecosystem, package, from, to, semver: "patch"|"minor"|"major"|"unknown"}}` with `pr.set` carrying CI; for `core/improve`: `{class}`.
- HTTP: `POST /api/rpc/<name>` with the JSON input as body. Response `{"ok": true, "result": ...}` or `{"ok": false, "error": {"code", "message", "reasons"?: string[]}}`. Codes and HTTP status: `invalid_input` 400, `not_found` 404, `guard_failed` 409, `conflict` 409, `forbidden_actor` 403, `herdr_unavailable` 503, `plugin_error` 500, `internal` 500. `invalid_input` messages are `<dotted.path>: <message>` lines from zod.
- `GET /api/events?since=<id>`: `text/event-stream`; first a `cursor` event whose `id:` and data are the id the stream delivers after (the `Last-Event-ID`, else `since`, else the latest event; an id beyond the latest counts as the latest), then one `data:` line of JSON per event row, a comment line every 20 s as keep-alive.
- `GET /api/artifacts/<taskId>/<file>` and `GET /api/transcripts/<taskId>/<file>` serve files from the home directory; the resolved path must stay inside its root, else 404. `GET /api/plugins/<id>/ui.mjs` serves an approved, enabled plugin's UI module with `content-type: text/javascript`.
- `GET /api/health`: `{ok: true, version, pid}`.

### MCP server and skills

`packages/mcp/src/build.ts` exports `buildServer({invoke, skills, entrySkills}): McpServer` with server name `fctry`:

- One tool per definition with `mcp: true`, named by replacing `.` with `_` (`task_start`). The handler calls `invoke(name, input)` and returns the result as one text content block of JSON; an error becomes `isError: true` with `<code>: <message>` and the reasons one per line.
- Prompts `start`, `pause`, `continue`, `plugins`, `projects`, `gate`, `intake`, `retro`, each with one optional string argument `args`. The prompt is the body of the entry skill followed, for non-blank input only, by the verbatim request under `## User request`. Hosts that show MCP prompts as slash commands get the entry points without any install.
- One more prompt per enabled plugin whose manifest has `entrySkill: true`, named like the plugin, with the body of `run/skills/<id>/<id>/SKILL.md`. The stdio server has none: it carries the core registry only.
- The Skills extension: a `SkillCatalog` over `run/skills`, attached before connecting.

Daemon: route `apps/web/src/routes/mcp.ts` builds `createMcpHandler(() => buildServer({invoke: engine.invoke as agent, ...}))` once and forwards `GET`, `POST` and `DELETE` to `handler.fetch(request)`. stdio: `fctry mcp` builds the same server with `invoke` posting to `/api/rpc` and the skills root read from `settings.get`, and connects a `StdioServerTransport`; it starts the daemon first when it is not running.

Skill tree: on daemon start and after every plugin change the engine rewrites `run/skills/<pluginId>/<skillName>/` by copying (never symlinking) the `skills/` directories of enabled plugins, then calls `catalog.reload()` and `handler.notify.resourcesChanged()` when `listChanged` is true. URIs are `skill://<pluginId>/<skillName>/SKILL.md`. `skill.list` returns `[{uri, name, description, plugin}]`; `skill.read {uri}` returns the file text and accepts any file URI of a listed skill, else `not_found`.

Every entry skill accepts unquoted instructions and context after its positional arguments, including multiple lines. Apply them within the skill's rules, carrying them through task selection, nested skills and delegation. Start and continue work the request in the current session and check the result against it; opening a session is not enough. Keep the text separate from the tool arguments. Pause records it in the appropriate handover fields instead of doing new work.

Skills shipped in `plugins/core/skills/` (Agent Skills format, frontmatter `name` and `description`):

| Skill | Contract |
| --- | --- |
| `start` (entry) | Arguments `[<task id> [reviewer]] [instructions...]`. Call `task_start`; read `brief.skill.uri` with `skill_read`; follow it, in a subagent on the model of `brief.run` for the agent's own harness when it can start one. Without an id: `task_list` for the project of the current directory, show startable tasks, ask which one. Pass the original request verbatim to the subagent or to continue for a paused task. |
| `pause` (entry) | Write the handover (summary, done, next, open questions, files) from the session, commit nothing, call `task_pause` with the task id or `cwd`. Report the id and `Continue with /fctry:continue <id>`. |
| `continue` (entry) | Arguments `<task id> [reviewer] [instructions...]`. Call `task_continue` without the instructions; read the handover and the stage skill; verify `handover.git.head` against the worktree and say so when it differs. Within the role and stage rules, apply the instructions before `brief.next` and the handover plan. Pass them verbatim to any stage subagent. |
| `plugins` (entry) | Sub-commands `list`, `add <path>`, `change <id>`, `remove <id>`, `enable`, `disable`, `run <plugin> <action> [task]`; `change` and writing a new plugin load `core/author-plugin`. |
| `projects` (entry) | Sub-commands `list`, `add <path>`, `remove <id>` through the project tools. |
| `gate` (entry) | Argument `[<project id>]`, else the project of the current directory. Read `gate_config`; ask for repository or user storage on first setup. Try CI and manifest checks in a throwaway worktree of the default branch with the gate's environment. After approval, write the repository file or give the user the command to save their local gate. Verify with `gate_config`. Only repository gates are committed on request. Never drop or loosen a check without the user's yes. |
| `intake` (entry) | Bring work in with the agent's own tools: tickets become `task_create` with kind `refine` (or `build` when the ticket already carries a valid spec), pull requests to review become kind `review`, dependency update PRs become kind `maintain`; lists the `ticket` and `input` shapes; never calls a tracker itself beyond the agent's own tools. |
| `retro` (entry) | Arguments `[<project id> \| all] [<days>]` (default the project of the current directory, 30 days). Reads `stats_get`, `correction_report`, `correction_list`, `task_list` and the costliest tasks' handovers, reviews and gate runs; asks the user what the records do not show; routes each finding, after the user's yes, to a correction class (`correction_classify`, `correction_add`), a knowledge entry (when the knowledge plugin is enabled), a follow-up task (`task_create`, source `fctry:retro`) or a recommendation to the human (gate, settings, plugin, fctry issue). Writes the record to `docs/retros/<date>.md` in the project's repository and, with the knowledge base, to folder `retros` of its space. Changes no code, gate file or setting and never writes an enforcer. |
| `refine` | The grill-with-docs interview: questions in rounds, each with a recommended answer, wait for the human; answer from the codebase instead of asking when it can; a resolved term is written to `GLOSSARY.md` at once and recorded with `decision_add kind=term`; a decision that is hard to reverse, surprising and a real trade-off becomes an ADR under `docs/adr/` and `decision_add kind=adr ref=<path>`; every other resolved answer is recorded with `decision_add kind=decision`. When no question is left, write the spec from the recorded decisions (`spec_set`), re-read it against `decision_list`, advance to `spec`. |
| `build` | Work in `brief.task.worktree.path` only. When `brief.feedback` is non-empty, fix every item first and answer each finding with `review_resolve` or `feedback_resolve`. Build in small steps, commit on the task branch, attach a screenshot or video for each visual criterion with `proof_attach`, try command criteria early with `proof_run`. Then `task_advance` and wait with `gate_get wait=true`; on red, read the failed lines and the `fix:` text, repair, advance again. Never edit `.fctry/gate.json`. |
| `validate` | Read-only description of the gate for an agent that lands in `validating`: wait with `gate_get wait=true`, then follow `brief.next`. |
| `review` | For role `reviewer` only. Inputs: ticket, spec, `git diff <merge-base>` of the worktree, the gate report. Change nothing. Report each finding with severity, file, line, one-sentence summary; `review_submit`. Checklist in `references/checklist.md` (trust boundary, state and idempotence, validators and tests, process output, boundaries), adapted from Aletha's 17 questions. |
| `ship` | Push the branch and open the pull request with the agent's own git and gh tools; body from the spec goal, the proof list and the review rounds; `pr_set`. While open: report CI with `pr_set`, bring review comments in with `feedback_add`, and when the PR is merged `pr_set state=merged`. |
| `review-pr` | Check the PR head out in the detached worktree, `task_update` with branch and base, review with the same checklist, `review_submit` with role `reviewer`. |
| `post-review` | Post the findings the human selected (`review_get`) as PR comments with the agent's own tools, then `task_advance`. |
| `maintain` | Check the PR head out, run the gate with `task_advance`, repair breakages caused by the update, push, report CI with `pr_set`. |
| `improve` | For one correction class: pick the lowest layer that can hold the rule (architecture, types, lint, test, gate check, skill text last), implement the enforcer, show it fails on the earlier mistake and passes on the tree, then `correction_rule`. |
| `author-plugin` | The plugin layout, manifest schema, server API and UI contract of this plan, with `plugin_scaffold` and `plugin_validate` as the loop. |

Every stage skill ends with the same rule: stop work only through `task_pause`, a finished stage, or an error reported with `error_report`.

`fctry skills install --harness <claude|agents>`:

- `claude`: writes `~/.fctry/harness/claude/fctry/` with `.claude-plugin/plugin.json` (`{"name": "fctry", "version": "<version>", "description": "Delegate and track work in the local fctry factory"}`), `skills/<entry>/SKILL.md` for the eight entry skills, and `.mcp.json` (`{"mcpServers": {"fctry": {"type": "http", "url": "http://127.0.0.1:<port>/mcp"}}}`); prints the directory and how to load it. The entry skills then run as `/fctry:start`, `/fctry:pause`, `/fctry:continue`, `/fctry:plugins`, `/fctry:projects`, `/fctry:gate`, `/fctry:intake`, `/fctry:retro`.
- `agents`: copies the entry skills to `~/.agents/skills/fctry-<name>/SKILL.md` with frontmatter `name: fctry-<name>` and prints the MCP config snippet.
- Both also write the entry skill of every enabled plugin whose manifest has `entrySkill: true` (`/fctry:<pluginId>`, `fctry-<pluginId>`). The engine keeps the ids of these plugins in `~/.fctry/run/entry-skills.json`, which the CLI reads.
- `fctry mcp config` prints the HTTP and the stdio (`{"command": "fctry", "args": ["mcp"]}`) config snippets.

### Plugins

Locations: built-in `plugins/core` (always enabled, cannot be removed); plugins shipped beside it (`plugins/github`), global and disabled until a human approves them; global `~/.fctry/plugins/<id>/` or any directory registered with `plugin.add`; project `<repo>/.fctry/plugins/<id>/`, discovered on `project.add` and `plugin.reload` and applied to that project's tasks only. When fctry runs from another installation (fnm and nvm install one per Node version), discovery moves the row of a shipped plugin whose path ends in the same `<package>/plugins/<id>` to this installation's directory, keeping its approval, enabled state and settings; a shipped plugin removed with `plugin.remove` stays out in the other installation too.

```
<plugin>/
  fctry-plugin.json
  skills/<name>/SKILL.md
  processes/<id>.json
  server.mjs      optional, runs inside the daemon
  ui.mjs          optional, browser ES module
```

Manifest (`pluginManifestSchema`, strict; every key except `schema`, `id`, `name`, `version` optional):

```json
{
  "schema": 1,
  "id": "dependabot",
  "name": "Dependabot maintenance",
  "version": "0.1.0",
  "description": "Triage and merge dependency updates",
  "minFctryVersion": "0.1.0",
  "processes": ["processes/security.json"],
  "patches": [{ "process": "core/build", "stageSkills": { "building": "dependabot/build" }, "limits": { "maxFixRounds": 1 }, "insertStages": [{ "after": "validating", "stage": { "id": "audit", "title": "Audit", "card": "gates", "skill": null, "driver": "system" }, "guards": ["dependabot:audit-clean"] }] }],
  "gateChecks": [{ "id": "audit", "run": "pnpm audit --audit-level high", "fix": "Update the vulnerable dependency" }],
  "actions": [{ "id": "approve-merge", "title": "Approve and merge", "appliesTo": { "process": "core/maintain", "stages": ["inbox", "ready"] }, "run": "gh pr review {pr.number} --approve && gh pr merge {pr.number} --squash --delete-branch", "via": "herdr", "confirm": true, "onSuccess": { "prState": "merged" } }],
  "launchers": [{ "id": "start-claude", "title": "Start with Claude", "harness": "claude", "prompt": "/fctry:start {task.id}" }],
  "hooks": [{ "on": "task.needs_human", "run": "node hooks/notify.mjs" }],
  "server": "server.mjs",
  "ui": "ui.mjs",
  "settingsPage": { "element": "fctry-dependabot-settings" },
  "cards": { "advisory": "fctry-dependabot-advisory-card" },
  "views": [{ "id": "advisories", "title": "Advisories", "element": "fctry-dependabot-advisories" }],
  "tabs": [{ "id": "advisory", "title": "Advisory", "element": "fctry-dependabot-advisory-tab", "processes": ["dependabot/security"] }]
}
```

- Patches apply to the base process in the order plugins were enabled; `insertStages` splits the transition leaving `after`: `after` to the new stage keeps the original guards, the new stage to the original target gets the patch's `guards`. A patch naming an unknown process, stage or guard puts the plugin in state `error`.
- Templates in `run`, `prompt`: `{task.id}`, `{task.title}`, `{task.branch}`, `{task.worktree}`, `{project.id}`, `{project.repoPath}`, `{pr.number}`, `{pr.url}`; an unresolved placeholder refuses the action with `invalid_input`. Values are shell-quoted when inserted into `run`.
- Actions run only from an explicit human click or `plugin.action` by a human actor. `via: "daemon"` runs `spawn` in the worktree (or repo when the task has none) with a 120 s timeout; `via: "herdr"` uses the herdr connector; `via: "command"` calls the command of the same plugin that `run` names (`<pluginId>.<verb>`) with `{id: <task id>}` as the acting human, expects `{ok, message?, lines?}` back (`ok: false` is exit code 1 with `message` as the error), and is offered only while that command is registered. Exit 0 with `onSuccess.prState` calls `pr.set`. The result (exit code, last 40 lines) is stored as a `task.note` event.
- `placement` (`card`, `detail`, `board`; `["card", "detail"]` without it) says where an action is offered. `["board"]` stands alone: the action shows as a text button beside the board's primary action on the board of `appliesTo.process`, needs `via: "command"`, takes neither `stages` nor `onSuccess`, and its command gets `{project?}` (the board's project) instead of `{id}`; its result is not stored as a note. A project plugin's board action is offered on its project's board only.
- Hooks are external commands run in the plugin directory with the event JSON on stdin, env `FCTRY_URL`, a 30 s timeout; a failure writes an `errors` row with source `plugin:<id>` and never blocks a transition. `on` is an event type, `*`, or a plugin event name (`github.synced`).
- Trust: a plugin whose manifest has `server`, `ui`, `hooks` or `patches` needs `approved = 1`, set only by a human through `plugin.approve` (UI button `Approve and enable` on the plugin page, which lists the plugin's files with sizes and sha256). `plugin.enable` by an agent on such a plugin returns `forbidden_actor` with `This plugin runs code in the daemon or changes a process. A human approves it on the Plugins page.` A change of the sha256 of any covered file resets `approved`, except for a plugin shipped with fctry whose files changed with an update of fctry: the approval also records the version in the `package.json` of the fctry package holding `plugins/core` (meta `plugin:<id>:approved-version`), and when that version differs from the recorded one the approval moves to the new files and the plugin loads again. An edit under the same version, or without a versioned `package.json` (a source checkout), resets `approved`. Plugins with only skills, processes, gate checks, actions and launchers can be enabled by agents.
- `entrySkill: true` makes the skill `skills/<id>/SKILL.md` an entry skill: `/fctry:<id>` after `fctry skills install`, and the MCP prompt `<id>`. A plugin named like one of the eight entry skills of fctry cannot set it.
- A plugin that declares `settings`, `buttons` or `settingsPage` has a settings page `/settings/plugins/<pluginId>` in the web app (Settings, Plugins): the element `settingsPage.element` of its `ui.mjs` (only while it is enabled and approved), the form generated from `settings` (per-project settings with a project picker), the `buttons`, and a link to its plugin page. `views` are pages a person works in, linked in the sidebar; a plugin's settings never go into a view.

Server module (`server.mjs`, default export `(fctry) => void | Promise<void>`), API typed as `PluginServerApi` in `packages/core/src/plugin-api.ts`:

```ts
interface PluginServerApi {
  z: typeof import('zod/v4');
  plugin: { id: string; version: string; dir: string };
  log(message: string, detail?: unknown): void;
  guards: { register(id: string, fn: (ctx: GuardContext) => GuardResult | Promise<GuardResult>): void };
  gate: { register(check: { id: string; run(ctx: GateContext): Promise<{ status: 'pass' | 'fail' | 'skip'; lines: string[]; fix?: string }> }): void };
  commands: { register(def: { name: string; description: string; input: ZodType; mcp?: boolean; human?: boolean; handler(input: unknown, ctx: { actor: string }): unknown | Promise<unknown> }): void; unregister(name: string): void };
  on(type: EventType | PluginEventName | '*', fn: (event: FactoryEvent) => void | Promise<void>): void;
  emit(name: string, data?: Record<string, unknown>, where?: { taskId?: string; projectId?: string }): FactoryEvent;
  onSignal(name: 'task.opened' | 'board.opened', fn: (signal: PluginSignal) => void | Promise<void>): void;
  onUnload(fn: () => void): void;
  kv: { get(key: string): unknown; set(key: string, value: unknown): void; delete(key: string): void; list(prefix?: string): string[] };
  call(command: string, input: unknown): Promise<unknown>;
  home: string;
  error(code: 'invalid_input' | 'not_found' | 'conflict', message: string): Error;
  brief: { register(fn: (ctx: { task: Task; project: Project; role: SessionRole }) => string | null | Promise<string | null>): void };
}
```

- Guard ids become `<pluginId>:<id>`, gate check ids `<pluginId>:<id>`, command names must be `<pluginId>.<verb>` (else the registration throws). A command with `human: true` answers `forbidden_actor` to every actor but `ui` and `cli`. `call` runs a registry command as actor `plugin:<id>`. `onUnload` functions run when the plugin is disabled, reloaded or removed and when the daemon stops; a module ends its timers there.
- `home` is the fctry home directory; a plugin keeps its own files below it. A command that throws `fctry.error(code, message)` answers `<code>: <message>` and writes no `errors` row; any other throw is `internal` and is recorded. A function given to `brief.register` runs for every `task.start` and `task.continue`; the string it returns becomes an entry of `brief.notes`, `null` or a blank string none.
- The host imports the module with `import(pathToFileURL(file).href + '?v=' + mtimeMs)`. Load errors, and any throw during registration, set state `error` with the message and leave the daemon running. A guard that throws or exceeds 5 s fails closed with reason `Guard <id> failed: <message>`. A gate check that throws is `fail` with the message. Event handlers run after the transaction; their errors go to `errors`.
- `emit` writes `plugin.event` named `<pluginId>.<name>` (`name` matching `^[a-z][a-z0-9_]*$`, `data` a JSON object of at most 16 KiB) for `where.taskId` or `where.projectId` (a project plugin's own project by default). Every other plugin's listeners and hooks for that name get it; the emitting plugin's do not. An emit inside a listener of a plugin event (and whatever it awaits) has that event's `depth + 1`; above 3 it throws. A core event written inside such a chain reaches listeners at the chain's depth; a hook of an event in a chain gets `FCTRY_EVENT_DEPTH`, the CLI sends it back as `x-fctry-event-depth`, and `/api/rpc` runs the command at that depth (0 to 3, else `invalid_input`). A job's scheduled runs and loading a plugin start no chain, and the daemon drops `FCTRY_EVENT_DEPTH` from its own environment when it starts. A plugin whose id is a core namespace (`task`, `review`, ...) cannot emit. `on` throws for a type that is neither an event type, `*` nor a plugin event name. `onSignal` listeners run beside the event chain with a 60 s timeout; a throw or timeout is recorded as a plugin error.
- `plugin.reload` drops all registrations of the plugin and imports again.

UI module (`ui.mjs`): defines custom elements whose tag starts with `fctry-<pluginId>-`. The web app imports each enabled, approved plugin's module once at start (`import('/api/plugins/<id>/ui.mjs?v=<version>')`) and renders the declared tag for a stage whose `card` names a plugin card, for a plugin tab on the detail page, at `/views/<pluginId>/<viewId>`, and for `settingsPage` on the plugin's settings page `/settings/plugins/<pluginId>` above the generated form. The host sets these properties and sets them again on every change: `task` (the `task.get` result; cards and tabs), `project` (views and the settings page), `fctry` (`{rpc(name, input): Promise<result>, navigate(path), theme: "paper" | "ink", styles: CSSStyleSheet}`). The token custom properties inherit into shadow roots; `fctry.styles` holds the primitive classes (`lamp`, `verdict`, `kv`, `panel`, `button`) for `adoptedStyleSheets`. An element that is not defined within 3 s of import renders the fallback `Plugin <id> did not define <tag>.` on the generic card.

`plugin.scaffold` writes a working skeleton (manifest, one skill, and per `with` entry a process, a `server.mjs` registering one guard, a `ui.mjs` defining one card element). `plugin.validate` returns `{ok, problems: [{path, message}]}` and checks: manifest schema, id equals directory name, every referenced file exists, each `SKILL.md` has `name` and `description` and its `name` equals its directory, processes parse and reference known cards, guards and skills, prefix and tag rules.

### Agent runs

On a board, `Working now` links to running turns, respecting the filter. Each link names the same destination as the card's agent status: `Agents` for a managed run, `Activity` for an external session, or `Task` if that process has no Activity tab. The age beside the status measures time in that state, not time in the stage. Starting, writing a handover and an attached session without a runtime state are not counted as working. `Go to` lists the current run below its task when searching by id. Selection follows the same result across live updates. When a selected run ends, its matching task is selected instead, never another task. In Agents, model and effort are the last values the runtime reported. The page labels launch settings shown in their place as `configured`. A headless reviewer ends after its last turn once the task has left review. Workers remain available for fix rounds; herdr terminals stay open.

`/agents` shows live runs, pending permissions, recent output and the controls supported by a selected run. The same human-only controls are available as `fctry agent` commands. Pi accepts steering and follow-ups. ACP queues up to 16 follow-ups in memory and sends the next only on `end_turn`, while the same run owns the task. An interrupt cancels a turn, a stop ends the runtime, a pause requests a real `task.pause` handover. No process outcome advances the task.

After a daemon restart, terminals reconnect by pane id; a lost pipe is a failed run. A start that failed before attachment (`attachedAt: null`) does not replace the previous conversation. Resume reuses a conversation only for a matching role, runtime, command and directory when the adapter supports it. On a paused gate or human decision with no agent role, `agent.resume` without a run id continues the task and returns `null`. No session opens and the handover stays available for the next agent. Pass `pausedStage` to refuse the operation if the task is no longer paused in that stage. Recent prompts and output stay local (last 200 entries per run).

`agents[process].runtime[role]` in settings or a project is `{kind, command?, modelSelection?, options?}`. ACP and Pi are built in and use `claude-agent-acp` or `pi --mode rpc` by default. Headless commands run without a shell in the task's worktree or repository. T3 Code and herdr are separate opt-in server plugins. They retain the ids `t3` and `herdr`. A role without a runtime uses herdr only while the plugin and the fallback are both enabled. When a plugin is inactive its explicit assignments are preserved, automatic starts are skipped and manual starts require activation or a new selection.

An approved server plugin can declare `agentRuntime: {fields?}` and call `agents.register` once with a synchronous ACP/Pi preset or a managed provider. The runtime id is `plugin/<id>`. The host validates string `options` per role at assignment and launch. `settings.agents` lists the applicable plugins, their availability and fields for the selected project. `agents.hasOpen()` reports open runs. The host blocks disabling, reloading or removing a provider with open runs. A human-triggered task action with `via: "agent"` names a launcher in the same manifest. The confirmation shows the role and runtime. The host resolves the approved prompt, appends the optional `steering` text literally and starts the role through `agent.start`. The start rejects an `expectedAgent: {role, runtime}` that no longer matches. It applies the normal task guards, worktree setup and concurrency limits. A server callback cannot invoke this human-only start. See the [SDK guide](../plugins/core/skills/create-plugin/guide.md#812-agent-runtimes).

`settings.set` accepts `scheduler: {maxConcurrentAgents?, maxRetries?, autoLaunch?}`. At most one live run per task and role. Five simultaneous non-idle runs by default; failed automatic starts have zero retries by default. `autoLaunch` opts into starting new Ready tasks with a valid spec (default false). Separately, the project's `autoLaunch.reviewer` starts a reviewer on entering review. Returning to a worker prompts a live worker, or starts one when `autoLaunch.worker` is on.

`Start agent` and `Resume agent` accept an optional steering prompt. It adds instructions to the first message for this launch only, including when you copy the prompt to start manually. It does not replace the launcher or require live steering support.

On a task, `Message agent` targets the current role and exact run. Draft comments in Changes keep a path, optional line and side, and the text the human writes. They last while the task stays open and can be copied or reviewed and sent in one message. No review finding, PR comment or task transition is created by sending.

### T3 Code plugin (`plugins/t3/`)

- `kind: "t3"` accepts the optional pair `modelSelection: {instanceId, model}` and no command. Without a pair the T3 project must supply its default. The project root has to match exactly one active T3 project by canonical path. A launched thread uses the task's existing worktree or the project root and runs in `approval-required` mode.
- Login is per daemon. `t3.connect` accepts a loopback HTTP(S) URL ending in `/mcp`, starts OAuth registration with PKCE and returns a five-minute sign-in link. A private loopback callback verifies the state and issuer. The browser approves in T3 Code. The daemon stores endpoint, access token and expiry in `secrets/t3.json` with mode 0600. The plugin imports a previous `secrets/t3.connection.json` grant on activation and removes the old file after successful storage. No command returns the token. `t3.status` reports local sign-in state. `t3.check` checks project matches and provider suggestions without launching a thread. `t3.disconnect` cancels a pending login or removes the saved grant and attempts revocation. A server change or disconnect requires all T3 runs to have ended.
- `agent_runs.t3_json` stores the endpoint, explicit provider/model if configured, T3 project, thread and turn IDs, verified link if available, message cursor and pending input. The daemon polls the external T3 MCP server, updates the projected task and appends responses to the run log. Restarting fctry reattaches to the saved thread without a prompt. A deliberate resume can send a continuation to the same conversation. An unconfirmed launch is reconciled by request ID in the original session. The scheduler never retries an uncertain T3 launch.
- `agent.answer` requires the local run ID, the current T3 request ID and answers keyed by question ID. Single answers are strings and multiple selections are arrays. Command and edit permissions must be approved in T3 Code. `agent.steer` redirects a turn and `agent.follow-up` waits in memory for completion while the same role owns the task. Interrupt, connection loss, restart and ownership changes can discard queued messages.
- A lost connection changes the run to `unknown` and blocks new input until the original turn is verified. For an unreachable thread the human can use `agent.detach` with the exact local run ID. This ends local observation only. The thread may still be running. `agent.stop` instead requests interruption of the matching T3 turn and releases the connection.

### herdr plugin

The approved plugin in `plugins/herdr/` uses `execFile` with JSON parsed from stdout and errors mapped to `herdr_unavailable`. Inactive plugins perform no client checks. The `herdr.enabled` flag now controls the optional fallback for unassigned roles. Explicit herdr assignments and terminal actions use the active plugin independently. `herdr.client` (`herdr`, the default, or `herdr-app`; the `Client` select on the Settings page) picks the CLI: `herdr`, the terminal multiplexer, described in the bullets below, or herdr-app, the desktop app, whose runtime herdr-core (`hc`) runs the terminals. Both clients answer the same commands and fill the same `agent_json` fields.

- herdr-app client (`hc --version` and `herdr-app --version` must both succeed, else the toggle says `herdr-app or hc was not found on PATH`): launch is `hc get --json <name>` (live when `state` is `live`), then `hc send --json -- <name> "<prompt>"` to a live agent or `hc run --json --bg --no-parent --name <name> --cwd <worktree or repo> --label herdr.space=fctry-<id lowercase without dash> -- <program> <args...> "<prompt>"`, any program and arguments of the harness; the label places the terminal in that space of the app window, and the prompt is the agent's first argument. `herdrWorkspace` holds the space id, `herdrPane` the terminal address (`t7`). Poll reads `status.state` of `hc get`: what the program reports through OSC 7501, `error` shown as `blocked`, nothing reported as `unknown`; a finished or unknown terminal clears the herdr fields. `herdr.focus` is `herdr-app do agent.focus --terminal <address>` and needs an open window. Actions `via: "herdr"`: `hc run --json --bg --no-parent --cwd <repo> --label herdr.space=<space> -- "<command>"`, `hc wait --json --timeout 120 <address>`, `hc read <address>` (last 40 lines); a finished terminal is removed with `hc rm` and its exit code reported, one still running stays open.

- `herdr.launch {id, launcher?}`: ensure the worktree (as `task.start` does); `herdr workspace create --cwd <worktree or repo> --label "<id> <title>" --no-focus`; `herdr agent start <name> --kind <program> --pane <root pane> [-- <args...>]` with the program and arguments of the harness (herdr accepts only the agent kinds it knows as program) and `name = fctry-<id lowercase without dash>-<w|r>` (`fctry-b14-w`); `herdr agent prompt <name> "<prompt>"`. Store `herdrName`, `herdrWorkspace`, `herdrPane` in `agent_json`. Default launchers in `config.json` `launchers`: `{id: "start", title: "Start", prompt: "/fctry:start {task.id}"}`, `{id: "continue", title: "Continue", prompt: "/fctry:continue {task.id}"}`, `{id: "review", title: "Review", prompt: "/fctry:start {task.id} reviewer"}`; the harness is the launcher's, else the agents harness of the stage's role in the task's process (project over `config.json`), else the project's. Plugins add launchers through their manifest. When an agent with that name is already live, only the prompt is sent.
- Poll: every 5 s, a changed terminal state updates the card and writes `agent.state_changed`. An unreachable service leaves the state unknown. A missing or replaced pane ends the run.
- Actions `via: "herdr"`: create a workspace at the repo path labelled `fctry action <task id>`, `herdr pane run <pane> "<command>; echo fctry-exit:$?"`, `herdr pane wait-output <pane> --regex "fctry-exit:[0-9]+" --timeout 120000`, `herdr pane read <pane> --source recent-unwrapped --lines 40`; exit code from the last match; on 0 `herdr workspace close <workspace>`, otherwise the workspace stays open and the UI says `The command failed. Its terminal is still open in herdr.`
- The built-in `core` plugin declares the action `approve-merge` shown above for `core/maintain`. It is shown only while herdr is enabled.
- Without a runtime task launchers offer a copy field with the prompt and working directory. With a runtime every launcher in the `Start agent` menu also has `Copy prompt`, and so do `Start agent` and `Resume agent` on cards (in the card's menu), on `Needs you` rows and in the detail header (launcher `start` or `continue`): it starts no agent and puts the rendered prompt on the clipboard (`Prompt of <title> copied.`); a prompt that cannot be rendered or copied opens the copy field titled `Copy prompt for <id>`.
- A board card and the detail page of a task in an agent stage offer `Start agent` only while no agent is attached to it (`agentAttached` false). A live run replaces launch controls on cards and the detail page, even during startup. `Open in Agents` shows the run; `Answer in Agents` goes directly to an outstanding request. With herdr, `Show terminal` opens the terminal. The launcher menu is placed with `position: fixed` from its button, so a scrolling board does not clip it, and closes on scroll.

### Improve loop and stats

- Automatic corrections (class `unclassified`): each blocker or major finding of a submitted review (source `task:<id>/review:<round>/<findingId>`, note = summary); each `task.needs_human` (source `task:<id>/escalation`, note = reason); each `task.resolve` with a note (source `task:<id>/human`, note = note). `correction.classify` sets the class (kebab-case; `dismissed` is reserved). `correction.report` lists classes with at least two distinct tasks and no `rule`.
- When a class first reaches two distinct tasks without a rule, the engine creates a `core/improve` task in `proposed` for the project with the most occurrences, title `Enforce: <class>`, ticket body listing the sources and notes. One open improve task per class.
- `error.report` and daemon-side failures (plugin, herdr, gate runner crash) write `errors` rows.
- `stats.get {project?, days = 30}` (pure maths in `packages/core/src/stats.ts` over tasks and events): tasks finished per day; lead time `finished_at - started_at` in hours, nearest-rank p50 and p90 per process; median time per stage from `task.stage_changed` intervals; first-pass review rate (build tasks whose first review approved / build tasks with a review); mean fix rounds of finished build tasks; escalation rate (tasks with a `task.needs_human` event / tasks started); red rate per gate check (runs where it failed / runs containing it); pauses per finished task and median paused duration; proof coverage (criteria with a passing current proof at finish / criteria). A value with a denominator under 5 is `null` and rendered as the words `not measured` in meta text, never as zero. `leadTime` and `stageTime` rows carry `processTitle`, the title of the effective process, absent when the process is gone.

### CLI

`packages/cli/src/bin.ts` (commander). Hand-written commands: `fctry up [--port <n>] [--no-open]`, `fctry down`, `fctry status`, `fctry open`, `fctry mcp`, `fctry mcp config`, `fctry skills install --harness <claude|agents>`, `fctry doctor` (Node version, git, daemon health, herdr, gate file of each project). Every registry command is generated as `fctry <group> <verb>` from its definition: `positional` keys as arguments, top-level scalar keys as `--kebab-case` options, arrays as repeatable options, objects as `--<key> <json>`; `--json <json|@file|->` supplies the input object, and individual options override its keys; a value `@path` reads the file; `--output json|text` (text prints tables for arrays of objects, key and value lines otherwise; default `text` on a TTY, `json` otherwise). Exit codes: 0 success, 1 command error (message on stderr), 2 usage, 3 daemon unreachable.

- `fctry up`: when `run/daemon.json` exists and `/api/health` answers, print the URL. Otherwise spawn the server detached (`node <packageRoot>/server/index.mjs`, env `HOST=127.0.0.1`, `PORT`, `FCTRY_HOME`), stdout and stderr to `logs/daemon.log`, poll `/api/health` for 15 s, write `run/daemon.json` (`{pid, port, url, version, startedAt}`), open the browser unless `--no-open`. A taken port prints `Port <n> is in use. Run "fctry up --port <other>".` and exits 1; the chosen port is saved to `config.json`.
- Every other command starts the daemon the same way when it is not running, unless `FCTRY_NO_AUTOSTART=1`.
- `fctry down` sends SIGTERM to the pid and removes `run/daemon.json`; the daemon handles SIGTERM by stopping the gate runner's children, closing the database and exiting 0.

### Web app

`apps/web`: React 19, TanStack Start, TanStack Query, plain CSS (`src/styles/tokens.css`, `base.css`, one CSS module per component; no utility framework, no component library). `src/start.ts` sets `defaultSsr: false`. `src/routes/__root.tsx` renders the shell and an inline head script that sets `data-theme` from `localStorage["fctry.theme"]`, else from `prefers-color-scheme`. The toggle writes that key.

Routes: `/` (Home), `/review`, `/refine`, `/build`, `/maintain` (search `project`, `process`), `/$area/$taskId` (search `tab`), `/stats`, `/corrections`, `/plugins`, `/plugins/$id`, `/projects`, `/settings`, `/settings/agents`, `/settings/notifications`, `/settings/plugins`, `/settings/plugins/$pluginId`, `/views/$pluginId/$viewId`; server routes `/mcp`, `/api/rpc/$`, `/api/events`, `/api/artifacts/$`, `/api/transcripts/$`, `/api/plugins/$id/ui[.]mjs`, `/api/health`.

Data: `src/lib/rpc.ts` exports `rpc(name, input)` typed from the core definitions and sending `x-fctry-actor: ui`; queries are keyed `[name, input]`. One `EventSource('/api/events?since=<last id>')` per origin (per tab without Web Locks or `BroadcastChannel`), held by the tab holding the Web Lock `fctry-events`, which relays every event on the `BroadcastChannel` `fctry-events` to the other tabs; when it closes, the next tab resumes after the last id. Each event invalidates `board.get`, `dashboard.get` and the `task.get` of the event's task; `gate.check_finished` patches the cached gate so lamps change without a refetch.

Views:

- Home: view title `Home`; region `Needs you` (rows of one line where the width allows: 4px `--hold` left bar, id with the project beside it, title, one-sentence reason, one text button; a click anywhere on a row opens its task or run, its buttons stay on top; the columns align over all rows). Sources in this order: status `needs_human` (reason from `needs_human_reason`, button `Open`); agent state `blocked` (the request and a direct link to the run when available); human-driven stages other than a process's first (`Spec is ready for your approval`, `Findings are ready to triage`, `Ready to merge`; `Open`); status `paused` (age and any handover summary, `Resume agent` or `Continue task` for stages without an agent). Region `In flight`: one table, a row per project, a column per area, each cell the count of active tasks in agent or system stages and the count waiting in the first stage as `4 in flight` / `2 waiting` on two lines; a click filters the area view. Region `Last 7 days`: one row of four plain figures with labels (merged, median lead time, first-pass review, escalated) at 1.25rem linking to Stats. Region `Open errors` when any exist, linking to Corrections.
- Area board: title, summary line, `Needs you` rail for this area (same row component, hidden when empty), process control when the area has several, columns from the effective process. All columns are equally wide. Column header: stage title and count at 0.9375rem weight 700 with a 2px `--text` rule beneath. The cards of a column are ordered by `board.get`: those under `Needs you` first, then by priority (lower first), then oldest first. A terminal column shows the 8 most recent rows and a text button `Show all`.
- Task detail: `Move task…` is in the `More task actions` menu beside the title. Held tasks show `Resume automation…` instead of a verdict. Verdict bar text by state, first match wins: needs human (`--hold` fill) `Needs you: <reason>`; paused (`--surface-2`) `Paused <age> ago by <agent>`; blocked agent's request; gate running `Gate running: <check id>`; latest gate red in an agent stage (`--hold`) `gate: RED (<ids>)`; failing CI (`--hold`) `Checks failing on pull request #<n>: <steps>`; reviewing `Review round <n> of <maxFixRounds + 1>`; terminal (`--go`) `Merged <age> ago` or the terminal stage title; otherwise the stage title and `brief.next`. Where the text names the task's pull request, `#<n>` links to it. For a live agent the link to the run is primary and `Pause task` is secondary. Otherwise the task offers `Start agent`, `Resume agent`, `Continue task`, `Approve spec` or `Post review`; needs human offers `Send back to <stage>` and `Override and advance to <stage>` only for available targets, plus `Cancel task`.
- Tabs: `ticket` (source line, title, body as rendered Markdown, labels); `spec` (rendered Markdown; criteria as a table id, kind, claim, command, lamp; `Frozen <date>` or `Not frozen`; a human can edit the Markdown in a textarea with `Save spec`); `decisions` (table kind, question, answer, ref, newest first); `changes` (a line `+n -n in n files against <merge base>`; left a sticky 17rem column with a `Filter files by path` field and the changed files as a directory tree: directories before files, each sorted by name, a chain of directories holding nothing else folded into one row, status letter on the right, WAI-ARIA tree keys; right every file's unified diff stacked in the order of the tree, each on a machine panel whose caption (path, status word, `+n -n`) sticks to the top of the page while the file is read and collapses the file when pressed; the tree marks the file at the top of the page and a file row brings its diff into view; a diff is read with `diff.file` only once its panel is within 1200px of the viewport and its lines are removed again beyond that, the panel keeping its height; the `diff`, `index`, `---` and `+++` header lines of git are not shown; every context, removed and added line shows its old and new line number in a sticky gutter in `--text-faint`; added lines `--go` text on `--diff-add`, removed lines `--hold` text on `--diff-del`; each diff scrolls sideways in a focusable region named `Diff of <path>`; a file diff over 2000 shown lines shows the first 2000 and `Show whole diff`; no worktree: `This task has no worktree yet. Starting the task creates it.`); `gates` (one meta line saying who started the shown run and when, naming the verdict in words only for an earlier run picked from the table; the lamp board as one row per check: lamp, id, state word, duration, `Show output` expanding its lines and `fix:`; below, earlier runs as rows time, verdict, failed ids); `proofs` (one block per criterion: lamp, id, claim; command proofs show command, exit code and a collapsible transcript panel; screenshots as a grid of `<img>` opening full size; videos as `<video controls preload="metadata">`; a proof with an old change key is labelled `stale: the change moved since this proof` with a hollow lamp; uncovered criterion: `No proof yet.` followed by the next step, e.g. `The gate runs this command when the task moves to Validating.`; images and videos carry a 1px `--line` border); `review` (one section per round, newest first: verdict in words (`Approved`, `Changes requested`), findings as rows severity, `file:line` in mono, summary, resolution or `open`; for `core/review` in `triage` each row has a checkbox `Post`); `activity` (events newest first as sentences with actor and time; handovers rendered in full with summary, done, next, open questions, files).
- Stats: tables per section, capped at 52rem, with 60px-wide plain bar cells for rates (bar in `--text`, never green or red); a period selector (7, 30, 90 days); the project comes from the sidebar switcher. Processes are named by title, by id in mono when they have none; in `Time per stage` the process is shown once per group. Processes, stages and checks whose figures are all `null` are not in their table but in a closed disclosure below it (`19 stages not measured`) with their counts; a table left without a row says so (`No stage had 5 stays in the last 30 days.`).
- Corrections (`/corrections`; named so because `Improve` is the process on the Maintain board): section `Classes` (class, occurrences, rule or `no enforcer`, linked improve task; classes without a rule first), section `Unclassified` (one row per correction: source with the task id linked when its area follows from the id prefix, date, note, and on the right a class input under a `Class` column heading with existing classes as suggestions, `Classify`, `Dismiss`; stacked below 900px), section `Errors` (time, source, message, expandable detail, `Mark resolved`).
- Plugins: table name, id, scope, version, state (`enabled`, `disabled`, `needs approval`, `error: <message>`; in `--hold-text` only for an error and for an approval withdrawn by a change of files, so a plugin nobody approved yet stays quiet, here and in Settings); detail page with manifest summary (processes and skills as plain lists, patches, actions, hooks, the cards, views, tabs and settings page it declares, code files with sha256, every other file in a closed disclosure `n other files`), for a plugin with a settings page the row `Settings` linking to it (`Open in Settings`) and no settings form of its own, `Approve and enable` / `Enable plugin` / `Disable plugin` / `Reload`.
- Projects: `Add project` form (path, optional name); a list of projects, one row each with name, id, path, default branch, harness and task counts, aligned in columns like a table and stacked on a narrow screen; each row has a `Show options` button that opens a panel under the row with the project's `Harness` field, its three settings and the effective gate checks (source `Local project settings` or the file relative to the repository, the `Fix` column in the text face), or `No gate configured for this project.` with an example; rows start closed and several can be open. Under the list `Default project settings`: the same harness field and three settings for `config.projectDefaults`, which new projects start with; projects already added keep their own. Every setting saves when it changes; the harness field suggests the agent kinds herdr knows, takes any command line and saves with `Save harness`.
- Settings: four pages under the title, linked as `General` (`/settings`), `Agents` (`/settings/agents`), `Notifications` (`/settings/notifications`) and `Plugins` (`/settings/plugins`) on one rule, the current one underlined; the links keep the chosen project. General: port (read-only, with the `fctry up --port` hint), herdr fallback, client selector and status when the plugin is active, launchers editor (`Save launchers` is disabled until something changed, with `Unsaved changes.` beside it), skill install commands, MCP config snippets with copy buttons. The theme is set with the toggle in the sidebar only. Notifications: the browser notifications, and a link to the desktop notification settings in Plugins. Plugins: `/settings/plugins` opens the first plugin with a settings page; `/settings/plugins/$pluginId` shows on the left the list of every plugin that declares `settings`, `buttons` or `settingsPage` (also disabled ones, with `disabled`, `needs approval` or `did not load` under the name), on a hairline rule with a 3px bar on it at the chosen plugin, and beside it the chosen plugin's page under its name as title: a notice with a link to its plugin page while it is not enabled, its `settingsPage` element, the generated settings form, its buttons, and a link to the plugin page; below 900px the list stacks above the page.
- Settings, Agents: the values for all projects, or with a project chosen in the sidebar that project's (`Show all projects` goes back). One section per process under a 2px rule, titled with its title and ref: a `<Role> harness` field per role its agent stages use (empty takes the value for all projects, else the project's harness, named in the hint), then its stages in order on a rail, a filled square where an agent works (`Worker agent`, `Reviewer agent`, with its skill), a hollow one for `You` and `fctry`, a faint one at the end. Under each agent stage its model rows (harness program, model, effort, `Remove`) on `--surface`, the rows set for all projects below a project's own as text with `All projects` and `Override`, and `Ask for a model`. `Save <process>` saves the whole process (an emptied one is removed), `Discard changes` while it differs; a row without a program, or without a model and an effort, is named and stops the save.
- Every page has its own document title, `<View> – fctry`; the task page `<task id> <task title> – fctry`. An unknown address shows `Page not found` inside the shell with a link to Home.

Accessibility floor: visible focus `outline: 3px solid currentColor; outline-offset: 2px`; every lamp has a text alternative (`title` and visually hidden state word); board columns are `<section aria-labelledby>` with lists; tabs follow the WAI-ARIA tabs pattern with arrow keys; `Esc` on a detail page returns to its board; colour is never the only carrier of a state (word or lamp shape accompanies it).

## Approach

### Orchestration rules

The main thread writes no feature code. It spawns `task` subagents in waves, runs the join checks, spawns the reviewers, dispatches fixes and commits. Its only own edits are `docs/spec.md` (first action below) and the composition file `packages/engine/src/modules.ts` (one line per engine module at each join).

1. First action: copy this plan file verbatim to `docs/spec.md` in the repository and commit it. Every subagent brief names `docs/spec.md` and the sections it must read; briefs never restate the spec.
2. A wave is one `task` call with all its slices in one `tasks[]` batch. Each slice brief has: `# Target` (the files it owns, from the tables below, and "edit nothing else"), `# Read` (spec sections and the contract files), `# Change` (the slice text below), `# Acceptance` (the slice's scoped test command). Subagents run only checks scoped to their own files; they never run the whole suite or a full build.
3. Join after every wave, by the main thread, in this order: add the wave's engine modules to `modules.ts`; run `pnpm typecheck && pnpm lint && pnpm test && pnpm build`; on red, send the failing output to the slice that owns the failing file (`write agent://<name>`, or a new `task` with the same file ownership when the agent is gone) and repeat.
4. Review after every green join, two reviewers spawned in parallel, both read-only:
   - Code review: agent `reviewer`, input `git diff <wave base>..HEAD` and `docs/spec.md`. It checks: behaviour, literals, error codes and messages match the spec section of each slice; every error path named in the spec exists and is tested; tests would fail on a plausible bug (no echo, wiring or source-text tests); no stub, `TODO`, mock or fixture is reachable from a production route; boundaries hold (`@fctry/core` imports no `node:*`, `@fctry/cli` does not import `@fctry/engine`, slices stayed inside their files); file paths served over HTTP cannot leave their root; template values are shell-quoted; origin and host checks cover every `/api/*` and `/mcp` route.
   - Design and UX check, in every wave that changes `apps/web` (waves 1 to 4): agent `task` instructed to change nothing. It starts the dev server, opens every route the wave added (the `/dev/*` routes in waves 1 and 2, the real routes on the seeded home from wave 3) in a browser in both themes at 1440, 1024 and 390 px, takes a screenshot of each, and judges them against the sections Tokens, Type, Hierarchy rules, Signature element, Card anatomy, Motion, Copy and the accessibility floor: one finding per violated rule with the screenshot path, plus keyboard reachability and focus visibility of every control and `prefers-reduced-motion` behaviour.
   - Both report findings as `{severity: blocker|major|minor|nit, file or route, line or screenshot, summary}`.
5. Every blocker and major finding is fixed before the next wave: the main thread groups findings by owning slice and dispatches one fix task per slice in parallel, then repeats join and review on the fix diff only. Minor and nit findings are fixed in the same pass when the owning slice is being touched anyway, otherwise listed in the final report. After two fix rounds with a blocker or major still open, the main thread stops and reports the open findings to the owner instead of starting the next wave.
6. After a clean review the main thread commits the wave (one commit per wave, plus one per fix round) and starts the next wave.

```mermaid
flowchart LR
  W[Wave: parallel task subagents] --> J{Join: typecheck, lint, test, build}
  J -- red --> F[Fix task to owning slice] --> J
  J -- green --> R[Code review and UX check in parallel]
  R -- blocker or major --> F
  R -- clean --> C[Commit] --> N[Next wave]
  F -- third round still open --> H[Stop, report to owner]
```

### Wave 0: foundation and contracts (one subagent)

Nothing else can run in parallel before the contracts exist.

- Scaffold: the root files and the six package skeletons as laid out in Architecture, with Aletha's tsconfig flags, ESLint (`strictTypeChecked`, `noInlineConfig: true`), Prettier and a root vitest config. `apps/web` from the TanStack Start "build from scratch" layout with `vite.config.ts` plugins `[tanstackStart(), nitro(), viteReact()]` and `src/start.ts` `defaultSsr: false`.
- Contracts in `@fctry/core` (`packages/core/src/`): `enums.ts`, `ids.ts`, `errors.ts` (error codes and `FctryError`), `events.ts`, `schemas/*.ts` (task, ticket, spec criteria, process, plugin manifest, gate config, gate run, proof, review, handover, brief, read models for `dashboard.get`, `board.get`, `stats.get`), `commands/*.ts` (every definition of the registry table with `input` and `output` schemas), `plugin-api.ts`.
- Contracts in `@fctry/engine` (`packages/engine/src/types.ts`, types only):

```ts
export type Handler = (input: unknown, ctx: { actor: Actor; engine: Engine }) => unknown | Promise<unknown>;
export interface EngineModule {
  name: string;
  handlers: Partial<Record<CommandName, Handler>>;
  start?(engine: Engine): void | Promise<void>;
  stop?(): void | Promise<void>;
  onEvent?(event: FactoryEvent, engine: Engine): void | Promise<void>;
}
export interface Engine {
  home: string;
  store: Store;
  processes: ProcessRegistry;   // effective(projectId, processId), setPatches(pluginId, patches), add(pluginId, process)
  guards: GuardRegistry;        // register(id, fn), evaluate(ids, ctx)
  gateChecks: GateCheckRegistry; // register(check), list(projectId)
  invoke(name: string, input: unknown, actor: Actor): Promise<unknown>;
  emit(event: NewEvent): FactoryEvent;
  subscribe(fn: (event: FactoryEvent) => void): () => void;
  close(): Promise<void>;
}
export declare function createEngine(opts: { home: string; corePluginDir: string; modules: EngineModule[] }): Promise<Engine>;
```

  `Store` lists one repository interface per table with the methods the handlers need. Modules talk to each other only through `engine.invoke`, the registries and events, so they can be written in parallel.
- Contracts in `@fctry/mcp` (`packages/mcp/src/types.ts`): `BuildServerOptions = {definitions, invoke(name, input): Promise<unknown>, skillsRoot: string, entrySkillsDir: string, version: string}` for `buildServer(opts): Promise<McpServer>` in `build.ts`, and `runStdio(opts: {rpcUrl: string}): Promise<void>` in `stdio.ts`.
- Acceptance: `pnpm install && pnpm typecheck && pnpm lint && pnpm build` pass; `pnpm dev` serves an empty page. Review for this wave is the code review only, with one extra check: every command, field, enum member and literal of the spec exists in the contracts under the spec's name.

### Wave 1: six parallel slices

| Slice | Owns | Change | Acceptance |
| --- | --- | --- | --- |
| CoreLogic | `packages/core/src/{spec,guards,process,flow-rules,gate-report,stats}.ts` and their tests | `parseSpec`, `freezeHash`, built-in guards as pure functions, `resolveProcess(base, patches)`, `nextAfterReview(count, limits)`, `nextAfterGate(...)`, `formatGateReport`, `normalizeReport`, stats maths | `pnpm vitest run packages/core`: every spec line form and each rejection message; each guard true and false; patches including `insertStages` and its error cases; report format and last line; fix-round arithmetic; a denominator of 4 yields `null` |
| Store | `packages/engine/src/store/**`, `packages/engine/migrations/**` | migration runner on `PRAGMA user_version`, the first migration, one repository per table implementing `Store`, event append and `since` query | `pnpm vitest run packages/engine/src/store`: migrate twice is a no-op; round trip of every repository; events are ordered and written in the caller's transaction |
| DesignSystem | `apps/web/src/styles/**`, `apps/web/src/components/**`, `apps/web/src/shell/**`, `apps/web/src/routes/__root.tsx`, `apps/web/src/routes/dev/primitives.tsx`, `apps/web/public/fonts/**` | fonts; `tokens.css` for both themes; `base.css`; primitives `Lamp`, `LampBoard`, `VerdictBar`, `MachinePanel`, `Kv`, `Button`, `TextButton`, `AttentionRow`, `StageLine`, `Tabs`, `Table`, `Field`, `Markdown`; the shell (sidebar, project switcher, theme toggle with the inline head script); dev-only route `/dev/primitives` rendering every primitive in every state | the route renders in both themes; component tests for `Tabs` keyboard behaviour and `LampBoard` state mapping |
| CorePlugin | `plugins/core/**` | `fctry-plugin.json` (with the `approve-merge` action and the default launchers), the five process files, the sixteen skills to their contracts, `skills/review/references/checklist.md` | a test in `plugins/core/core-plugin.test.ts` parses the manifest and every process with the core schemas, checks every stage skill resolves to a skill directory and every `SKILL.md` has `name` equal to its directory and a `description` |
| Cli | `packages/cli/**` | lifecycle commands, generated commands, `skills install`, `mcp config`, `doctor`, `fctry mcp` calling `runStdio` | `pnpm vitest run packages/cli`: option mapping from a definition, `--json` merged with options, `@file` values, exit codes 1, 2 and 3, all against a stub HTTP server |
| Mcp | `packages/mcp/**` | `buildServer`, the skills catalog over `skillsRoot`, prompts, `runStdio` | `pnpm vitest run packages/mcp`: an SDK client over stdio against `runStdio` with a stub rpc server sees exactly the `mcp: true` tool names, a tool error as `isError` with `<code>: <message>`, the six prompts, and `skill://core/start/SKILL.md` through `skills/list` and `resources/read` |

### Wave 2: five parallel slices

| Slice | Owns | Change | Acceptance |
| --- | --- | --- | --- |
| EngineTasks | `packages/engine/src/{engine,registries,git,worktree,process-loader,skills-tree}.ts`, `packages/engine/src/modules/tasks/**` | `createEngine`; module `tasksModule` with handlers for project, task, spec, decision, feedback, pr, review, skill, settings, view (dashboard and board read models), diff; sessions, pause, continue, wait; the review and feedback side effects; `onEvent` for `gate.finished` applying `nextAfterGate`; worktree create and remove; materialising `run/skills` | `pnpm vitest run packages/engine/src/modules/tasks` with a temp home and temp git repo: project add, task create, idempotent import, start creates the worktree at the stated path, pause by `cwd`, continue with and without handover, every `conflict` case, reviewer-session rule, three `changes-requested` reviews escalate on the third with the stated reason and two do not, `retry`, `override`, `cancel` |
| Gate | `packages/engine/src/modules/gate/**` | module `gateModule`: config loader from the main checkout, runner, built-in `proofs`, proof and artifact handlers, `gate.run`, `gate.get` with `wait`, `onEvent` starting a run when a task enters a `system` stage | `pnpm vitest run packages/engine/src/modules/gate` against a fake `Engine`: pass, fail, skip by `files`, env scrubbing, budget cut-off text, invalid config yields the `gate-config` check, command proof pass and regex mismatch, visual criterion needs an artifact at the current change key, `proof.attach` extension and size limits, a second `gate.run` returns the running run |
| UiBoard | `apps/web/src/features/{board,home,cards}/**`, `apps/web/src/routes/dev/board.tsx` | Home and area board as components taking the `dashboard.get` and `board.get` read models as props; every card template of the anatomy table; `cardRenderers: Record<string, Component>` with a generic fallback; a `launch?: ReactNode` slot on cards; typed fixtures in the feature folder; `/dev/board` showing Home and all four boards from fixtures | the dev route renders every card template and the empty states in both themes |
| UiDetail | `apps/web/src/features/detail/**`, `apps/web/src/routes/dev/detail.tsx` | detail page as a component taking `task.get` plus tab data as props: header, stage line, verdict bar mapping, action bar by state with the note dialog, all tabs including the diff viewer and proofs, a `tabRenderers` map and a `launch?: ReactNode` slot; `/dev/detail` with one fixture per task kind and state | component tests for the verdict mapping (one per rule, first match wins), the diff truncation at 2000 lines, the order of the file tree and that a diff is read only near the viewport |
| UiAdmin | `apps/web/src/features/{stats,improve,plugins,projects,settings}/**`, `apps/web/src/routes/dev/admin.tsx` | the five pages as components taking their read models as props, with every table, form and empty state; `/dev/admin` from fixtures | the dev route renders all five pages in both themes; a test that a `null` stat renders `not measured` |

### Wave 3: six parallel slices

| Slice | Owns | Change | Acceptance |
| --- | --- | --- | --- |
| DaemonSurface | `apps/web/src/server/**`, `apps/web/src/routes/api/**`, `apps/web/src/routes/mcp.ts` | the engine singleton on `globalThis.__fctryEngine`; server routes `/api/rpc/$`, `/api/events`, `/api/artifacts/$`, `/api/transcripts/$`, `/api/plugins/$id/ui[.]mjs`, `/api/health`, `/mcp`; origin and host checks; SIGTERM handling | `pnpm vitest run apps/web/src/server` (handlers called with `Request` objects): rpc success and each error code with its HTTP status; a foreign `Origin` gets 403; a traversal path on artifacts gets 404; SSE delivers an event appended after connect |
| UiWiring | `apps/web/src/lib/**`, `apps/web/src/routes/{index,review,refine,build,maintain,stats,corrections,plugins,projects,settings}.tsx`, `apps/web/src/routes/plugins.$id.tsx`, `apps/web/src/routes/$area.$taskId.tsx` | typed `rpc` client, the SSE subscription with query invalidation and the gate-lamp cache patch, every production route wired to rpc, human actions calling their commands, search params `project`, `process`, `tab`, `Esc` back navigation | a test of the invalidation map (event type to query keys) and of the lamp patch on `gate.check_finished` |
| Loop | `packages/engine/src/loop.test.ts`, `tools/seed.mjs` | the end-to-end build loop test over `tasksModule` and `gateModule` together; the seed script: two projects in temp git repos with real diffs and at least one task in every stage and status of every built-in process, including a red gate, a green gate, three review rounds, a paused task with handover, an escalated task, a screenshot and a video proof | `pnpm vitest run packages/engine/src/loop.test.ts` with a repo whose `gate.json` has the check `test -f ok.txt`: red run sends the task back and counts the round; an identical red report escalates with the stated reason; creating `ok.txt` advances to `reviewing`; a branch-side edit of `.fctry/gate.json` does not change the checks run; approve advances to `pr`; `pr.set merged` finishes the task and removes the worktree. `node tools/seed.mjs` exits 0 on a temp home |
| Plugins | `packages/engine/src/modules/plugins/**` | module `pluginsModule`: discovery, validation, scaffold, add, enable, approve, disable, reload, remove; process and patch registration; server module loading with the API object; hooks; actions `via: "daemon"`; template rendering with shell quoting | `pnpm vitest run packages/engine/src/modules/plugins`: a scaffolded plugin with `server` and `ui` validates, is refused for an agent `enable`, loads after `plugin.approve`; its guard blocks and then allows a patched transition; a throwing guard fails closed and the engine keeps answering; editing `server.mjs` resets approval; a project plugin's process appears only for its project; an unresolved placeholder refuses the action |
| Herdr | `plugins/herdr/**`, `packages/engine/src/modules/herdr/**` | module `herdrModule`: connector, launch, poll, auto-launch through `onEvent`, actions `via: "herdr"`, `herdr.status`, `herdr.focus` | `pnpm vitest run packages/engine/src/modules/herdr` with a fake `herdr` script on `PATH` that records its arguments and prints canned JSON: the exact command sequence for a launch and for an action, the state-change event on a poll, `herdr_unavailable` when the fake exits 1, no launch when herdr is disabled |
| Improve | `packages/engine/src/modules/improve/**` | module `improveModule`: automatic corrections through `onEvent`, classify, report, rule, improve-task creation, errors, `stats.get` over the store | `pnpm vitest run packages/engine/src/modules/improve`: two escalations classified into one class create exactly one `I-` task; `correction.rule` satisfies `correction.ruled`; stats over a fixture event log match hand-computed values |

At this join the main thread also adds `packages/engine/src/registry.test.ts`: the union of all module handler keys equals the set of command definitions.

### Wave 4: two parallel slices, then final verification

| Slice | Owns | Change | Acceptance |
| --- | --- | --- | --- |
| UiExtensions | `apps/web/src/features/{plugin-ui,launch}/**`, `apps/web/src/routes/views.$pluginId.$viewId.tsx`, `apps/web/src/lib/renderers.ts`, plus only those lines in the shell and in the wave 3 route files that pass renderers, plugin views and the `launch` slot in | loading plugin UI modules; the custom-element host component with the `task`, `project`, `fctry` properties, the shared stylesheet and the 3 s fallback; plugin cards and tabs registered into `cardRenderers` and `tabRenderers`; plugin views in the sidebar; launch controls (launcher menu, `Show terminal`, the copy field without a runtime) filled into the `launch` slots; plugin actions as buttons with confirmation | a component test: the host sets the three properties and renders the fallback text for an undefined tag |
| Package | `tools/package.mjs`, `packages/cli/src/paths.ts` | `dist/fctry/` with `package.json` (`name: "fctry"`, `bin: {"fctry": "bin/fctry.mjs"}`, `engines.node >= 24.15`), the CLI bundled to `bin/fctry.mjs` with rolldown, the Nitro output as `server/`, `plugins/core/`; the CLI passes `FCTRY_CORE_PLUGIN` to the daemon, which falls back to the workspace path in dev | `node tools/package.mjs`, `npm pack` in `dist/fctry`, install the tarball into a temp directory, `npx fctry up --no-open --port <free port>`, `npx fctry status` prints the URL, `npx fctry down` |

After the wave 4 join and reviews, the main thread runs the whole Verification section once. A failed item goes back through rule 5.

## Critical files and anchors

- `/Users/alexanderbiermann/Develop/trellis/docs/site/styles.css`: lines 7-27 tokens, 440-505 lamp board, 509-568 verdict fill, 979-1040 slab panel with caption and badge; copy the mechanics, replace the raw colours with the semantic tokens above.
- `/Users/alexanderbiermann/Develop/trellis/packages/core/src/gate-config.ts` and `gate-result.ts`: schema style (`z.strictObject`, kebab ids, dotted-path errors) and result shape to model `gateConfigSchema` and `gateRunSchema` on.
- `/Users/alexanderbiermann/Develop/trellis/packages/core/src/stop-guard.ts`: `normalizeReport` and the "same hash means no progress" rule reused for `red_rounds`.
- `/Users/alexanderbiermann/Develop/trellis/packages/core/src/review.ts` and `.agents/skills/review-pr/references/checklist.md`: severities, must-resolve rule and the checklist the `review` skill adapts.
- `/Users/alexanderbiermann/Develop/trellis/tsconfig.base.json`, `eslint.config.js`, `package.json`: config to mirror in wave 0.

## Verification

Prerequisites: Node >= 24.15, pnpm, git; working directory `/Users/alexanderbiermann/Develop/fctry`; every command below uses a throwaway home: `export FCTRY_HOME=$(mktemp -d)`.

1. Static and unit: `pnpm typecheck && pnpm lint && pnpm test` exit 0.
2. Build loop through the CLI against the real daemon, in a temp repo `R` with one commit and `.fctry/gate.json` containing the check `{"id": "ok-file", "run": "test -f ok.txt"}`:
   - `pnpm fctry up --no-open` prints `http://127.0.0.1:4780`.
   - `pnpm fctry project add $R` prints the project id.
   - `pnpm fctry task create --project <id> --kind build --title "Demo" --spec @spec.md` (spec with Goal, Scope and `- **P1** ok file exists: \`test -f ok.txt\` exits 0`) prints `B-1`.
   - `pnpm fctry task start B-1 --output json` returns a brief with `task.stage: "building"`, a `worktree.path` ending in `-worktrees/B-1`, and `skill.uri: "skill://core/build/SKILL.md"`.
   - `pnpm fctry task advance B-1` then `pnpm fctry gate get B-1 --wait` prints a report ending `gate: RED (ok-file, proofs)`; `pnpm fctry task get B-1 --output json` shows `stage: "building"`, `red_rounds: 1`.
   - `touch <worktree>/ok.txt`, advance again: report ends `gate: GREEN`, stage is `reviewing`.
   - `pnpm fctry task start B-1 --role reviewer --output json` gives a second session id; `pnpm fctry review submit B-1 --session-id <it> --verdict changes-requested --json @findings.json` moves the stage to `building` with `fix_rounds: 1`. After a fix, requesting changes again leaves status `needs_human` and `needs_human_reason` equal to `Review still requests changes after 2 review rounds`.
3. Pause and continue: on a fresh task in `building`, `pnpm fctry task pause --cwd <worktree> --json @handover.json` sets status `paused`; `pnpm fctry task continue <id> --output json` returns that handover and status `active`.
4. MCP against the running daemon of item 2: a throwaway script with the SDK client on `http://127.0.0.1:4780/mcp` lists exactly the `mcp: true` tools, calls `task_start` on a fresh build task and reads the returned `skill.uri` through `skill_read` and through `resources/read`; the same script over `pnpm fctry mcp` (stdio) gets the same tool list. Manually: add the HTTP config from `pnpm fctry mcp config` to an agent, run the `start` prompt for a seeded task and observe the session appear on the task's Activity tab.
5. UI: `node tools/seed.mjs` then `pnpm fctry up`; open `http://127.0.0.1:4780`. Check in both themes at 1440, 1024 and 390 px wide: Home lists the escalated, the spec-approval, and the paused task under `Needs you` before anything else; the Build board shows six columns with the six card anatomies of the table above; the escalated task's detail page shows a red verdict bar with its reason and three resolution buttons; the Gates tab shows the lamp board with the failed check in red and its `fix:` line; the Proofs tab plays the seeded video and opens the screenshot; with `prefers-reduced-motion` nothing animates; tabbing reaches every control with a visible focus ring. Run a gate on a seeded task from the CLI and watch its lamps change on the open board without a reload.
6. Plugins: `pnpm fctry plugin scaffold demo --with server --with ui`, `pnpm fctry plugin validate ~/.fctry/plugins/demo` prints `ok`; an MCP `plugin_enable` is refused with the approval sentence; after `Approve and enable` in the UI the plugin's card renders on its stage and `skill_list` includes its skill.
7. herdr (only with herdr installed and running): approve and enable the herdr plugin, select it for the worker and click `Start agent` on a Ready build task; a workspace labelled with the task id appears in herdr with the agent started and the prompt `/fctry:start <id>` submitted; the card shows the agent state within 5 s. Without a runtime the same place shows the copy field.
8. Package: the acceptance of the Package slice passes on a clean clone.

Items 5 to 7 are carried out by the design and UX check subagent of the last wave with a browser, and its screenshots are the record; the main thread runs items 1 to 4 and 8 itself.

## Assumptions and contingencies

Owner-overridable decisions:

- The daemon is the only process that touches `fctry.db`; the CLI needs the daemon and starts it on demand.
- Worktrees are created by the daemon beside the repository at `<parent>/<repo>-worktrees/<taskId>`; branches are named `fctry/<id>-<slug>`.
- Gate checks come from local project settings or the main checkout's `.fctry/gate.json`, never from the task branch.
- Plugins that run code or patch a process need a human's approval; purely additive plugins can be enabled by agents.
- PR state, CI state and review comments reach fctry only when an agent or script reports them (`pr_set`, `feedback_add`); fctry never calls GitHub itself. The one exception is a human-triggered action run through herdr.
- Default port 4780; fonts are bundled so the UI works offline.
- An approved refine task creates its build task automatically.

Unverified points with the fallback already decided:

- Nitro's Node server reading `HOST` and `PORT` (unverified, the Cli slice confirms in the Nitro docs): if it uses other names, set `NITRO_HOST` and `NITRO_PORT` as well.
- The exact install line for the Nitro Vite plugin (the TanStack deployment skill shows `nitro@npm:nitro-nightly@latest`; unverified whether a stable `nitro` now ships the `nitro/vite` entry): the wave 0 subagent reads `docs/start/framework/react/guide/hosting.md` of TanStack Router and uses what it states.
- `nodeSkillFiles` export path and whether a catalog root may hold skills two levels deep (`<plugin>/<skill>/SKILL.md`) (unverified): if not, implement the `SkillFiles` interface (`list`, `read`) over `run/skills` in `packages/mcp/src/skill-files.ts`; if nested paths are refused, build one `SkillCatalog` per plugin with `prefix: <pluginId>` and serve them through one `SkillsExtension` built from a `SkillSource` that merges their entries.
- `McpServer.registerPrompt` signature and the SDK client's stdio transport import path (unverified): the Mcp slice reads `docs/servers/prompts.md` and `docs/clients/connect.md` of the SDK first.
- A native `import()` of a `file:` URL from inside the Nitro bundle (unverified): if the bundler rewrites it, load plugins through `new Function('u', 'return import(u)')`.
- How Claude Code loads a local plugin directory (unverified): the Cli slice runs `claude plugin --help` and prints the matching command from `fctry skills install`; if only marketplaces are supported, it also writes `~/.fctry/harness/claude/.claude-plugin/marketplace.json` listing the plugin.
- Self-hosted variable fonts with the `wdth` axis through `@fontsource-variable/archivo` and `@fontsource-variable/martian-mono` (unverified): if the packages lack the width axis, download the variable woff2 files of both families into `apps/web/public/fonts/` and declare them with `@font-face` (`font-stretch: 62% 125%` and `75% 112.5%`).
- JSON field names of `herdr agent get` (unverified): the Herdr slice runs `herdr api schema --json` and reads the agent state from the field it documents; without herdr installed it reads https://herdr.dev/docs/socket-api/.
- Subagents reading `docs/spec.md`: if a subagent cannot hold the whole file, its brief names the line ranges of its sections; the spec is never split into per-slice copies.
- A `reviewer` or UX-check subagent without a usable browser: the main thread opens the routes itself with the eval `browser` namespace, saves the screenshots under `local://shots/` and hands their paths to the UX-check subagent.
