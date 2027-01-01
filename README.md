# fctry

fctry is a local software factory: one daemon with a web UI, an MCP server and a CLI through which
coding agents take on work and report it. Work is organised in four areas (Review, Refine, Build,
Maintain), each with a board whose columns are the stages of a process. A task moves when its
guards pass: a green gate, proven criteria, an approving review.

fctry has no model and no agent of its own. Agents reach it from the harness you already use, and
everything stays on your machine: the daemon listens on 127.0.0.1 only.

<!-- x-release-please-start-version -->

> **Status: pre-release.** Version 0.2.17 is on npm as
> [`@alxbiermann/fctry`](https://www.npmjs.com/package/@alxbiermann/fctry), see
> [Quick start](#quick-start).

<!-- x-release-please-end -->

Documentation: <https://alxbiermann.github.io/fctry/>

## Why

One agent in one terminal is easy to follow. Five agents in three repositories are not:

- **Work is scattered.** Each agent runs in its own terminal and worktree. Nothing lists what is in
  flight.
- **Done is a claim.** An agent reports success. Whether the checks pass is somewhere in the
  scrollback.
- **A stopped session forgets.** What was done and what comes next ends with the session, unless
  someone writes it down.
- **A stuck agent waits.** It keeps waiting until someone happens to look at its terminal.

## How it works

A task in the Build area goes from a frozen spec to a merged pull request. The daemon moves it from
stage to stage when the guards of the transition pass; a red gate, requested changes and feedback
on the pull request send it back to Building. Cards on the board cannot be dragged.

```mermaid
flowchart LR
  R[Ready] -->|spec.frozen| B[Building]
  B -->|worktree.present| V{Validating}
  V -- "gate red" --> B
  V -- "gate.green, proofs.complete" --> W[Reviewing]
  W -- "changes requested" --> B
  W -->|review.approved| P[PR]
  P -- "feedback.open" --> B
  P -->|pr.merged| M[Merged]
```

| Area     | Stages                                             | What it is for                                                                                                                  |
| -------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Review   | Inbox, Reviewing, Triage, Posting, Posted          | Pull requests of others. An agent reviews in a detached worktree, and you choose which findings are posted.                     |
| Refine   | Inbox, Grilling, Spec, Approved                    | From ticket to spec. An agent interviews you until the open questions are resolved, then writes goal, scope and proof criteria. |
| Build    | Ready, Building, Validating, Reviewing, PR, Merged | From spec to merged pull request, through the gate and an independent review.                                                   |
| Fix      | Inbox, Fixing, Validating, Reviewing, PR, Merged   | A process of the Build area: a clear defect without an interview. The agent reproduces it, writes the spec and fixes it.        |
| Maintain | Inbox, Working, Validating, Mergeable, Merged      | Dependency updates. An agent validates the pull request of an update and repairs what it breaks.                                |
| Improve  | Proposed, Working, Validating, Enforced            | A process of the Maintain area: a mistake corrected in two tasks becomes a task that ends with an enforcer.                     |

The gate runs the project's checks on the task's worktree, the frozen proof criteria
last. After 3 red gate rounds, an unchanged red report or a final review that still requests
changes, the task stops and appears under Needs you. Build and Fix allow 2 reviews by default,
including the first. Change **Maximum review rounds** in **Settings → General** or override it
for one project under **Projects → Show options**.

## Quick start

Requirements: Node 24.15 or newer, git.

```sh
npm install -g @alxbiermann/fctry
fctry setup              # skills and MCP server for your agent harnesses, then the daemon
fctry project add /path/to/your/repository
fctry open               # the web UI at http://127.0.0.1:4780
```

The package installs the `fctry` command: CLI, daemon, web UI and MCP server in one, without
runtime dependencies.

Run `fctry gate init <project>` in your terminal or `/fctry:gate <project>` in your agent.
Choose **Repository** for a shared `.fctry/gate.json` in the main checkout or **User** to keep
the gate in your local project settings without writing to the repository. A local gate takes
precedence. `fctry gate config <project>` shows which one runs. Both use the same format:

```json
{ "schema": 1, "checks": [{ "id": "lint", "run": "pnpm lint", "fix": "pnpm lint --fix" }] }
```

[Your first task](https://alxbiermann.github.io/fctry/first-task.html) walks one Build task from
its spec to the merge.

## Connect an agent

`fctry setup` finds the harnesses you have (Claude Code, Codex, Cursor, Gemini CLI, OpenCode,
omp), asks which to set up, writes the entry skills, adds the fctry MCP server and starts the
daemon. Claude Code gets the fctry plugin, which brings the skills and the MCP server; the others
read the skills from `~/.agents/skills` and get the MCP server through their own `mcp add` command
or config file. In a script, `fctry setup --yes --harness codex` takes the defaults without
asking.

Give any entry skill instructions or context directly after its arguments. No quotes needed.
For example, in Claude Code:

- `/fctry:start B-14 Test slow responses as well.`
- `/fctry:continue B-14 Fix the timeout before changing the retry logic.`
- `/fctry:continue B-14 reviewer Check the error cases.`
- `/fctry:pause B-14 Next time, start with the failing CI job.`
- `/fctry:retro all 14 Focus on time spent waiting for reviews.`

Start and continue act on the request in the current session, ahead of the handover plan and
within the role and stage rules. Pause puts the instructions in the handover instead.

By hand, per harness:

```sh
fctry skills install --harness claude   # the Claude Code plugin; prints how to load it
fctry skills install --harness agents   # the skills in ~/.agents/skills/fctry-<name>/
fctry mcp config                        # the MCP config for any other MCP client
```

`fctry mcp config` prints both MCP configs. Over HTTP, with the daemon running:

```json
{
  "mcpServers": {
    "fctry": {
      "type": "http",
      "url": "http://127.0.0.1:4780/mcp"
    }
  }
}
```

Over stdio, which starts the daemon when needed and needs a `fctry` command on your PATH:

```json
{
  "mcpServers": {
    "fctry": {
      "command": "fctry",
      "args": ["mcp"]
    }
  }
}
```

## Start with a task

On **Home**, add a Git repository and choose **New task**. A title is enough to save the task.

- **Plan an idea** starts an interview in Refine. You can group independent questions and
  still review the spec before creating a Build.
- **Fix a bug** starts with a report. Give the agent the symptoms and reproduction steps you have.
- **Build from a spec** accepts Markdown or fields for the goal, scope and proof criteria.
  You can finish the spec later. Only include proof commands you trust, as the gate runs them.
  With automatic launch enabled, **Skip automatic start for this task** keeps this Build in Ready
  until you start it yourself, even after editing its spec.

The preview shows the project's stages and what happens next. In **Settings → Agents**, add
**Working preferences** for each process, such as which browsers to check. A project can replace
the default instructions. The agent receives them on start and continue. Specific task instructions
take precedence, and the same gates and human approvals still apply.

## Start and control agents

In **Settings → Agents**, choose a runtime per process and role. A project can override the
defaults. **ACP** (e.g. `claude-agent-acp`) and **Pi** (`pi --mode rpc`) are built in. Install
and authenticate the chosen program on the daemon's PATH. ACP gets the fctry MCP server.
An agent without MCP uses the CLI. You can also copy the task prompt without a runtime.

**T3 Code** and **herdr** ship as independent plugins. Under **Agent plugins**, choose
**Review** for each one you want, inspect its server code and choose **Approve and enable**.
Then assign it under **Processes**. For herdr, choose the client in **Settings → General**.
**Use herdr for unassigned roles** is optional. Turning off that fallback keeps explicit
herdr assignments working. Finish open runs before disabling a plugin. Your saved choices
survive deactivation and upgrades. A role assigned to an inactive plugin waits for you to
enable it or choose another runtime.

To add another provider, run `fctry plugin scaffold lab --with agent`. The [plugin guide](plugins/core/skills/create-plugin/guide.md#812-agent-runtimes)
covers role fields, ACP and Pi presets, custom transports and task buttons that start a run.

Open **Agents** to start a task, read its live output and respond to requests. On the task,
**Message agent** addresses the current run. In **Changes**, choose **Comment** on a file or
the plus beside an added or removed line. Collect comments across files and choose **Review
message** to edit and send them together. You can also copy the draft for another agent.
Drafts last until you leave the task. This action never posts a review to a pull request.

Follow **Needs you** to answer a task question in **Decisions** or a runtime question in
**Agents**. A task note stays in Activity. Use task feedback for work the next session should
pick up. The CLI also supports agent control.

```sh
fctry agent start B-14
fctry agent list
fctry agent inspect B-14
fctry agent prompt B-14 "Add a regression test"
fctry agent pause B-14
# After the agent has saved its handover:
fctry agent resume B-14
```

With Pi, ACP or T3 Code, `fctry agent follow-up B-14 "Run the integration tests"` queues work for
after the current turn. Pi and T3 Code also support `steer` to redirect a turn in progress.
ACP and T3 Code follow-ups stay in memory and can be discarded on interruption, error, a change
of owner or daemon restart.

`interrupt` cancels a turn; `stop` ends a run. Neither saves a handover or advances the task.
`pause` asks the agent to save one first. If the task paused during a gate, `resume` continues
the gate without starting an agent. The harness keeps its own conversation; the task,
gates and review stay in fctry. The daemon stores recent prompts and output locally, so don't
put secrets in prompts.

### T3 Code

After enabling the T3 Code plugin, connect the local daemon once.

1. Open the same repository in fctry and T3 Code. Copy the local MCP URL from T3 Code under
   **Settings → Sharing & access**, or run `t3 mcp url` on a host with its CLI.
2. In fctry, open **Settings → Agents → Connect T3 Code**, enter the URL and open the sign-in
   link. Choose **Supervised** in T3 Code. Sign in on the same machine as the fctry daemon.
3. Use **Check projects and models** to verify the folder match without starting an agent. Under
   **Processes**, edit the worker or reviewer and choose **T3 Code**. Set a provider ID and model
   when the T3 project has no default, then save.
4. Choose **Start agent** on a task. The supervised thread uses the task's existing worktree or
   the project root for a process without a worktree. Follow the run in **Agents**. Answer
   questions there and use **Open in T3 Code** for command and edit approvals.

The daemon keeps the login in a private file under `FCTRY_HOME/secrets`. Reconnect to the same
endpoint after access expires. A restart reconnects to the saved thread without resending the
prompt. A lost connection temporarily blocks messages. If the original server is permanently
unavailable, **More agent actions → Detach locally** releases the local run. Check the original
thread before starting new work because it may still be running.

The CLI offers `fctry t3 connect <url>`, `fctry t3 status`, `fctry t3 check` and
`fctry t3 disconnect`. Use `fctry agent inspect B-14` for current run and request IDs.
`fctry agent answer B-14 <run-id> <request-id> --answers '{"view":"Timeline"}'` answers
a question whose ID is `view`. Use a JSON array for a multiple-choice selection.

Each fctry task and role can have its own T3 thread. The
[external T3 API](https://t3.codes/docs/outside-agents) reserves direct subagent delegation for
agents running inside T3 Code. This integration accepts loopback servers only. The agent provider
configured in T3 Code receives the task instructions and any messages you send.

### Automatic start

Starting new Ready tasks automatically is **off by default**. Agents use your local tools and
accounts, so enable automatic starts only for trusted work. Project settings separately control
dispatch on review and on return to a worker.

## GitHub connector

The plugin `github` ships with fctry and is optional. With a personal access token it reads the
GitHub API for every project whose `origin` is a github.com repository: a pull request that waits
for your review becomes a Review task, a Dependabot pull request becomes a Maintain task whose
card says whether it is ready to merge or what holds it back: CI steps, merge conflicts or a base
that moved on. It syncs every 15 minutes and reads only, unless you switch on Approve and merge:
then a Maintain card can approve and merge its pull request.

On Maintain, group by dependency to compare the same package across projects. **Mergeable only**
shows open, up-to-date pull requests with passing checks and a positive merge report, including
ones still in Inbox. Turn it off to find updates that need an agent.

```sh
fctry plugin approve github   # or Approve and enable on the Plugins page
```

Then save the token in Settings, Plugins, GitHub connector of the web UI. See
[The GitHub connector](https://alxbiermann.github.io/fctry/github.html).

## GitHub Security

Approve the optional `github-security` plugin alongside `github`. Give the connector's token
**Dependabot alerts: read** and turn on Dependabot alerts for each project in Settings, Plugins,
GitHub connector. **Security** shows each dependency vulnerability once by CVE or GHSA, even
without a pull request. Expand it to compare affected projects, packages, manifests and fixes.
A sync never creates tasks or starts agents.

Open matching work, confirm a small npm update as a Fix, or plan a migration in Refine. Start the
agent on the task page. A merged PR is not proof of a fix: GitHub must report the alert as fixed.
See [GitHub Security](https://alxbiermann.github.io/fctry/github.html#security).

## Feature map

The optional `feature-map` plugin connects user journeys to source files and executable checks.
The **Feature map** page shows which files each feature covers and when it was verified. The
**Features** tab on a task shows affected features and changes outside the map.

```sh
fctry plugin approve feature-map
fctry skills install --harness claude    # or your harness, to get /fctry:feature-map
```

On **Feature map**, choose **Create feature map** or **Update feature map** to open a Build task.
Or run `/fctry:feature-map create my-project` in your agent, then `/fctry:feature-map update my-project`
for later changes. Commit `.fctry/feature-map.json` with the maps. It keeps the original commit
and the last processed commit. Updates use only the committed source diff since that point.

For one journey use `/fctry:feature-map map the search flow in my-project`. Maps live in the repository,
in `.agents/skills/verify-<app>/features/<id>.md`, with `drivers/<id>.mjs` next to `features/`.
Refine identifies affected features. Build and Fix update their maps and run the drivers in the
worktree. Review compares the behavior with the maps. The gate checks the saved records without
running project code. By default, projects without maps need no changes.

See [Feature map](https://alxbiermann.github.io/fctry/plugins.html#feature-map) for the format,
how to verify a feature and when the gate blocks a change.

## Knowledge base

The plugin `knowledge` ships with fctry and is optional. It keeps what agents learn while they
work, what you tell them to remember and the documents you hand them as Markdown files under
`~/.fctry/knowledge/`: one space per project, and shared spaces about you, your organisation and
other topics. Agents search it before they plan (`knowledge_search`), record into it
(`knowledge_add`) and are told so in every task brief; only you delete entries. The Knowledge page
of the web UI searches, shows and edits the same files, and so can any editor.

```sh
fctry plugin approve knowledge           # or Approve and enable on the Plugins page
fctry skills install --harness claude    # again, to get /fctry:knowledge in your agent
```

Then `/fctry:knowledge ingest <file, link or text>` puts a document in, and
`/fctry:knowledge <question>` looks something up. See
[The knowledge base](https://alxbiermann.github.io/fctry/knowledge.html).

## Desktop notifications

The plugin `notify` ships with fctry and is optional. The daemon then tells you on the desktop when
a task newly appears under Needs you, also when no fctry tab is open: with `terminal-notifier` on
macOS when it is installed (a click opens the task), else with `osascript`, and with `notify-send`
on Linux. Its settings choose what notifies and set quiet hours.

```sh
fctry plugin approve notify   # or Approve and enable on the Plugins page
```

Then send a test notification from Settings, Plugins, Desktop notifications and allow notifications
when macOS asks.
See [Desktop notifications](https://alxbiermann.github.io/fctry/notify.html).

## Sessions

The plugin `sessions` ships with fctry and is optional. It reads the metadata of the logs your agent
harnesses keep on this machine (Claude Code, Codex, omp and OpenCode; Cursor and Gemini CLI are not
read yet) and shows how much of the agent work in your registered projects ran through fctry tasks
and how much bypassed them: per harness and model, with wall time, tokens and cost where the log
has them, what became of the factory tasks per harness, and the list of direct sessions. It keeps
no prompt or response text, and nothing leaves your machine. Agents can read the numbers with
`sessions_stats`.

```sh
fctry plugin approve sessions   # or Approve and enable on the Plugins page
```

Then open the Sessions page. See [Sessions](https://alxbiermann.github.io/fctry/sessions.html).

## From a checkout

To work on fctry itself, run it from the repository; this also needs pnpm. In the checkout,
`pnpm fctry …` runs the same CLI as `fctry …`.

```sh
git clone https://github.com/AlxBiermann/fctry.git
cd fctry
pnpm install
pnpm build
pnpm fctry up
```

## Demo data

In a checkout:

```sh
export FCTRY_HOME=$(mktemp -d)
node tools/seed.mjs
pnpm fctry up
```

The seed creates two projects in temporary git repositories with real diffs, and tasks in every
stage and every status of every built-in process. The CLI talks to whichever daemon answers on the
home's port: when another fctry daemon already runs on 4780, start the demo on its own port with
`pnpm fctry up --port 4781`.

## Repository layout

| Path                      | Contents                                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------------- |
| `packages/core`           | Pure logic: schemas, ids, processes, the spec parser, the gate report, stats and the command definitions |
| `packages/engine`         | The daemon's engine: store, command handlers, git, the gate runner, plugins, agents and the improve loop |
| `packages/mcp`            | The MCP server built from the command definitions, prompts and skills                                    |
| `packages/cli`            | The `fctry` command                                                                                      |
| `packages/plugin-sdk`     | The types of a plugin (`plugin-sdk.d.ts`) and the reference for writing one                              |
| `apps/web`                | The web UI and the daemon's HTTP server: `/api/rpc`, `/api/events`, `/mcp` and the rest                  |
| `plugins/core`            | The built-in plugin: the six processes and their skills                                                  |
| `plugins/feature-map`     | The optional feature map: user journeys, source coverage and driver verification across tasks            |
| `plugins/github`          | The optional GitHub connector: review requests and Dependabot pull requests from the GitHub API          |
| `plugins/github-security` | Dependabot alerts across projects and reviewed fixes through the GitHub connector                        |
| `plugins/knowledge`       | The optional knowledge base: Markdown entries per project and shared, searched and filled by agents      |
| `plugins/notify`          | The optional desktop notifications: the daemon tells you when a task newly needs you                     |
| `plugins/sessions`        | The optional Sessions view: which agent sessions ran through the factory, read from local harness logs   |
| `tools/`                  | `seed.mjs` fills a throwaway home with demo data; `package.mjs` builds the npm package in `dist/fctry`   |
| `docs/site/`              | The website, deployed to GitHub Pages                                                                    |
| `docs/spec.md`            | The original build plan                                                                                  |

## Development

```sh
pnpm dev            # the web app with hot reload
pnpm test           # the unit tests (vitest)
pnpm typecheck      # tsc for every package
pnpm lint           # eslint
pnpm format:check   # prettier
pnpm package        # the npm package in dist/fctry
```

## Releasing

[release-please](https://github.com/googleapis/release-please) makes the releases
(`.github/workflows/release.yml`). Every push to `main` opens or updates a release pull request
named `release: <version>` once there are `feat` or `fix` commits since the last release. It
sets the new version in every package and plugin manifest, in this README and on the website, and
adds those commits to `CHANGELOG.md`. Below 1.0.0, `feat` and `fix` raise the patch number and a
breaking change raises the minor number.

To release, merge the release pull request. The workflow then tags the merge commit
`v<version>`, creates the GitHub release, runs typecheck, lint and tests on that commit, builds
the package and publishes it to npm with trusted publishing; no npm token is stored anywhere.

A version in the README or on the website that names the fctry release sits between
release-please marker comments; release-please changes the version there and nowhere else.

One-time setup:

1. On GitHub, under Settings → Actions → General → Workflow permissions, turn on "Allow GitHub
   Actions to create and approve pull requests".
2. On npmjs.com, under the settings of `@alxbiermann/fctry` → Trusted publishing, add a GitHub
   Actions publisher: user `AlxBiermann`, repository `fctry`, workflow `release.yml`, no
   environment, with `npm publish` allowed. The first publish has to follow within two days, so
   add it shortly before merging the first release pull request.
3. After that first publish, under Settings → Publishing access, choose "Require two-factor
   authentication and disallow tokens".

## License

Apache-2.0, see [LICENSE](LICENSE).
