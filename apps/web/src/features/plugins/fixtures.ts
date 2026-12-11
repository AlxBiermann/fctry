import { pluginSummarySchema, type PluginDetail, type PluginSummary } from "@fctry/core";

const CORE_SKILLS = [
  "build",
  "continue",
  "create-plugin",
  "fix",
  "improve",
  "intake",
  "maintain",
  "pause",
  "plugins",
  "post-review",
  "projects",
  "refine",
  "review",
  "review-pr",
  "ship",
  "start",
  "validate",
];

/** The built-in plugin: always enabled, cannot be disabled or removed. */
export const corePluginFixture: PluginDetail = {
  id: "core",
  scope: "builtin",
  projectId: null,
  path: "/Users/you/Develop/fctry/plugins/core",
  version: "0.1.0",
  enabled: true,
  approved: true,
  state: "enabled",
  error: null,
  loadedAt: "2026-12-09T08:00:00.000Z",
  name: "fctry core",
  description:
    "The built-in processes (build, fix, refine, review, maintain, improve) and the skills agents follow in them",
  needsApproval: false,
  approvalReason: null,
  manifest: {
    schema: 1,
    id: "core",
    name: "fctry core",
    version: "0.1.0",
    description:
      "The built-in processes (build, fix, refine, review, maintain, improve) and the skills agents follow in them",
    processes: [
      "processes/build.json",
      "processes/fix.json",
      "processes/refine.json",
      "processes/review.json",
      "processes/maintain.json",
      "processes/improve.json",
    ],
    actions: [
      {
        id: "approve-merge",
        title: "Approve and merge",
        appliesTo: { process: "core/maintain", stages: ["ready"] },
        run: "gh pr review {pr.number} --approve && gh pr merge {pr.number} --squash --delete-branch",
        via: "herdr",
        confirm: true,
        onSuccess: { prState: "merged" },
      },
    ],
    launchers: [
      { id: "start", title: "Start", prompt: "/fctry:start {task.id}" },
      { id: "continue", title: "Continue", prompt: "/fctry:continue {task.id}" },
      { id: "review", title: "Review", prompt: "/fctry:start {task.id} reviewer" },
    ],
  },
  files: [
    {
      path: "fctry-plugin.json",
      size: 1184,
      sha256: "f119210cf28a5b3eddf855c54f28a64700698af533b518610d829958c566c14f",
      covered: true,
    },
    {
      path: "processes/build.json",
      size: 1630,
      sha256: "19ed40bf62c399b8492efda5b9a9184b68cf4d9d4a165b38557b9d14201d0c03",
      covered: true,
    },
    {
      path: "skills/start/SKILL.md",
      size: 2104,
      sha256: "77f067a92f4482201dc1dc645f47cdaf7c8467e76bde0ab39014627125654bea",
      covered: true,
    },
  ],
  processes: [
    "core/build",
    "core/fix",
    "core/refine",
    "core/review",
    "core/maintain",
    "core/improve",
  ],
  settings: { values: {}, projects: {} },
  jobs: [],
  buttons: [],
  skills: CORE_SKILLS,
};

/** A global plugin with code and a process patch, waiting for a human's approval. */
export const dependabotPluginFixture: PluginDetail = {
  id: "dependabot",
  scope: "global",
  projectId: null,
  path: "/Users/you/.fctry/plugins/dependabot",
  version: "0.1.0",
  enabled: false,
  approved: false,
  state: "needs_approval",
  error: null,
  loadedAt: null,
  name: "Dependabot maintenance",
  description: "Triage and merge dependency updates",
  needsApproval: true,
  approvalReason: "Changed since approval: server.mjs, lib/api.mjs (new).",
  manifest: {
    schema: 1,
    id: "dependabot",
    name: "Dependabot maintenance",
    version: "0.1.0",
    description: "Triage and merge dependency updates",
    minFctryVersion: "0.1.0",
    processes: ["processes/security.json"],
    patches: [
      {
        process: "core/build",
        stageSkills: { building: "dependabot/build" },
        limits: { maxFixRounds: 1 },
        insertStages: [
          {
            after: "validating",
            stage: { id: "audit", title: "Audit", card: "gates", skill: null, driver: "system" },
            guards: ["dependabot:audit-clean"],
          },
        ],
      },
    ],
    gateChecks: [
      {
        id: "audit",
        run: "pnpm audit --audit-level high",
        fix: "Update the vulnerable dependency",
      },
    ],
    actions: [
      {
        id: "approve-merge",
        title: "Approve and merge",
        appliesTo: { process: "core/maintain", stages: ["inbox", "ready"] },
        run: "gh pr review {pr.number} --approve && gh pr merge {pr.number} --squash --delete-branch",
        via: "herdr",
        confirm: true,
        onSuccess: { prState: "merged" },
      },
    ],
    launchers: [
      {
        id: "start-claude",
        title: "Start with Claude",
        harness: "claude",
        prompt: "/fctry:start {task.id}",
      },
    ],
    hooks: [{ on: "task.needs_human", run: "node hooks/notify.mjs" }],
    server: "server.mjs",
    ui: "ui.mjs",
    cards: { advisory: "fctry-dependabot-advisory-card" },
    views: [{ id: "advisories", title: "Advisories", element: "fctry-dependabot-advisories" }],
    tabs: [
      {
        id: "advisory",
        title: "Advisory",
        element: "fctry-dependabot-advisory-tab",
        processes: ["dependabot/security"],
      },
    ],
    settings: [
      {
        key: "intervalMinutes",
        label: "Sync interval",
        help: "Minutes between two syncs of the open pull requests.",
        type: "number",
        default: 30,
        min: 5,
        integer: true,
      },
      { key: "autoMerge", label: "Merge patch updates", type: "boolean", default: false },
      {
        key: "strategy",
        label: "Merge method",
        type: "select",
        options: [
          { value: "squash", label: "Squash" },
          { value: "merge", label: "Merge commit" },
        ],
        default: "squash",
      },
      { key: "token", label: "GitHub token", type: "secret" },
      { key: "label", label: "Label", type: "string", scope: "project" },
    ],
    buttons: [
      {
        command: "dependabot.sync",
        title: "Sync now",
        help: "Reads the open pull requests at once.",
      },
    ],
    settingsPage: { element: "fctry-dependabot-settings" },
  },
  files: [
    {
      path: "fctry-plugin.json",
      size: 1712,
      sha256: "05b3abf2579a5eb66403cd78be557fd860633a1fe2103c7642030defe32c657f",
      covered: true,
    },
    {
      path: "server.mjs",
      size: 3480,
      sha256: "b3eacd33433b31b5252351032c9b3e7a2e7aa7738d5decdf0dd6c62680853c06",
      covered: true,
    },
    {
      path: "ui.mjs",
      size: 5120,
      sha256: "d3ef7de562f9a4a34a9a0b05a112955fdecdd0102c3faae5eeb03a195091a5e4",
      covered: true,
    },
    {
      path: "hooks/notify.mjs",
      size: 612,
      sha256: "0648298b48be031996277ae472115a46e7964d2ac3882e61b84351f3c3f8a547",
      covered: true,
    },
    {
      path: "processes/security.json",
      size: 1240,
      sha256: "19ed40bf62c399b8492efda5b9a9184b68cf4d9d4a165b38557b9d14201d0c03",
      covered: true,
    },
    {
      path: "skills/build/SKILL.md",
      size: 1890,
      sha256: "9c53c074d7ac6a2728b638ac1f376c5fa9eb8f71603017c3ea638c2fd40548df",
      covered: true,
    },
    {
      path: "vendor/advisories.db",
      size: 3_200_000,
      sha256: "4a1f7de562f9a4a34a9a0b05a112955fdecdd0102c3faae5eeb03a195091a5e4",
      covered: false,
    },
  ],
  processes: ["dependabot/security"],
  settings: {
    values: {
      intervalMinutes: { value: 30, set: false },
      autoMerge: { value: true, set: true },
      strategy: { value: "squash", set: false },
      token: { value: null, set: true },
    },
    projects: { aletha: { label: { value: "dependencies", set: true } } },
  },
  jobs: [
    {
      id: "sync",
      everyMinutes: 30,
      running: false,
      lastRunAt: "2026-12-09T07:30:00.000Z",
      lastDurationMs: 840,
      lastError: "GitHub answered 401: Bad credentials",
      nextRunAt: "2026-12-09T08:00:00.000Z",
    },
  ],
  buttons: [
    {
      command: "dependabot.sync",
      title: "Sync now",
      help: "Reads the open pull requests at once.",
      available: false,
      reason: "Approve the plugin to use this.",
    },
  ],
  skills: ["build"],
};

/** A project plugin in state error: its manifest does not parse. */
export const brokenPluginFixture: PluginDetail = {
  id: "release-notes",
  scope: "project",
  projectId: "aletha",
  path: "/Users/you/Develop/aletha/.fctry/plugins/release-notes",
  version: "0.2.0",
  enabled: true,
  approved: true,
  state: "error",
  error: "fctry-plugin.json: views.0.element: must start with fctry-release-notes-",
  loadedAt: "2026-12-09T08:00:00.000Z",
  name: "Release notes",
  description: null,
  needsApproval: true,
  approvalReason: null,
  manifest: null,
  files: [
    {
      path: "fctry-plugin.json",
      size: 402,
      sha256: "05b3abf2579a5eb66403cd78be557fd860633a1fe2103c7642030defe32c657f",
      covered: true,
    },
    {
      path: "ui.mjs",
      size: 2210,
      sha256: "d3ef7de562f9a4a34a9a0b05a112955fdecdd0102c3faae5eeb03a195091a5e4",
      covered: true,
    },
  ],
  processes: [],
  settings: { values: {}, projects: {} },
  jobs: [],
  buttons: [],
  skills: [],
};

/** A skills-only plugin an agent may enable without approval. */
export const docsPluginFixture: PluginDetail = {
  id: "docs",
  scope: "global",
  projectId: null,
  path: "/Users/you/.fctry/plugins/docs",
  version: "1.0.0",
  enabled: false,
  approved: false,
  state: "disabled",
  error: null,
  loadedAt: null,
  name: "Docs upkeep",
  description: "A skill that keeps the docs in step with the code",
  needsApproval: false,
  approvalReason: null,
  manifest: {
    schema: 1,
    id: "docs",
    name: "Docs upkeep",
    version: "1.0.0",
    description: "A skill that keeps the docs in step with the code",
  },
  files: [
    {
      path: "fctry-plugin.json",
      size: 388,
      sha256: "05b3abf2579a5eb66403cd78be557fd860633a1fe2103c7642030defe32c657f",
      covered: true,
    },
    {
      path: "skills/docs/SKILL.md",
      size: 1320,
      sha256: "9c53c074d7ac6a2728b638ac1f376c5fa9eb8f71603017c3ea638c2fd40548df",
      covered: true,
    },
  ],
  processes: [],
  settings: { values: {}, projects: {} },
  jobs: [],
  buttons: [],
  skills: ["docs"],
};

/** A loaded plugin with a setting and two buttons, one of whose commands is not registered. */
export const notifyPluginFixture: PluginDetail = {
  id: "notify",
  scope: "global",
  projectId: null,
  path: "/Users/you/.fctry/plugins/notify",
  version: "0.1.4",
  enabled: true,
  approved: true,
  state: "enabled",
  error: null,
  loadedAt: "2026-12-09T08:00:00.000Z",
  name: "Desktop notifications",
  description: "The daemon tells you on the desktop when a task newly needs you",
  needsApproval: true,
  approvalReason: null,
  manifest: {
    schema: 1,
    id: "notify",
    name: "Desktop notifications",
    version: "0.1.4",
    server: "server.mjs",
    settings: [{ key: "paused", type: "boolean", label: "Paused tasks", default: false }],
    buttons: [
      {
        command: "notify.test",
        title: "Send test notification",
        help: "Ignores the sources and quiet hours.",
      },
      { command: "notify.ping", title: "Ping" },
    ],
  },
  files: [
    {
      path: "fctry-plugin.json",
      size: 412,
      sha256: "05b3abf2579a5eb66403cd78be557fd860633a1fe2103c7642030defe32c657f",
      covered: true,
    },
  ],
  processes: [],
  settings: { values: { paused: { value: false, set: false } }, projects: {} },
  jobs: [],
  buttons: [
    {
      command: "notify.test",
      title: "Send test notification",
      help: "Ignores the sources and quiet hours.",
      available: true,
      reason: null,
    },
    {
      command: "notify.ping",
      title: "Ping",
      help: null,
      available: false,
      reason: "server.mjs does not register notify.ping.",
    },
  ],
  skills: [],
};

export const pluginDetailFixtures: readonly PluginDetail[] = [
  corePluginFixture,
  dependabotPluginFixture,
  docsPluginFixture,
  brokenPluginFixture,
  notifyPluginFixture,
];

/** `plugin.list` for the same plugins: each detail cut down to the summary keys. */
export const pluginListFixture: PluginSummary[] = pluginDetailFixtures.map((plugin) =>
  pluginSummarySchema.parse(
    Object.fromEntries(pluginSummarySchema.keyof().options.map((key) => [key, plugin[key]])),
  ),
);
