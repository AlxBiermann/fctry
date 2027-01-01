import { z } from "zod";

/** The four built-in areas of work; each has a board in the UI. */
export const AREAS = ["review", "refine", "build", "maintain"] as const;
export type Area = (typeof AREAS)[number];
export const areaSchema = z.enum(AREAS, { error: `must be one of ${AREAS.join(", ")}` });

/** Built-in task kinds; a plugin may add kinds matching `KIND_PATTERN` (`ids.ts`). */
export const BUILTIN_KINDS = AREAS;
export type BuiltinKind = Area;

export const TASK_STATUSES = ["active", "paused", "needs_human", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const taskStatusSchema = z.enum(TASK_STATUSES, {
  error: `must be one of ${TASK_STATUSES.join(", ")}`,
});

/** Statuses of a task that still counts as open (blocks `project.remove`). */
export const OPEN_TASK_STATUSES: readonly TaskStatus[] = ["active", "paused", "needs_human"];

/** Who moves a task out of a stage. */
export const STAGE_DRIVERS = ["human", "agent", "system"] as const;
export type StageDriver = (typeof STAGE_DRIVERS)[number];
export const stageDriverSchema = z.enum(STAGE_DRIVERS, {
  error: `must be one of ${STAGE_DRIVERS.join(", ")}`,
});

export const WORKTREE_MODES = ["branch", "detached", "none"] as const;
export type WorktreeMode = (typeof WORKTREE_MODES)[number];
export const worktreeModeSchema = z.enum(WORKTREE_MODES, {
  error: `must be one of ${WORKTREE_MODES.join(", ")}`,
});

/** The role a session holds for its whole lifetime. */
export const SESSION_ROLES = ["worker", "reviewer"] as const;
export type SessionRole = (typeof SESSION_ROLES)[number];
export const sessionRoleSchema = z.enum(SESSION_ROLES, {
  error: `must be one of ${SESSION_ROLES.join(", ")}`,
});

/** Why a session ended. */
export const SESSION_END_REASONS = [
  "replaced",
  "paused",
  "finished",
  "cancelled",
  "resolved",
] as const;
export type SessionEndReason = (typeof SESSION_END_REASONS)[number];
export const sessionEndReasonSchema = z.enum(SESSION_END_REASONS, {
  error: `must be one of ${SESSION_END_REASONS.join(", ")}`,
});

/** Card templates of the built-in UI; a plugin card is named in its manifest's `cards`. */
export const CARD_TEMPLATES = [
  "ready",
  "working",
  "gates",
  "findings",
  "pr",
  "done",
  "ticket",
  "grill",
  "spec",
  "bump",
] as const;
export type CardTemplate = (typeof CARD_TEMPLATES)[number];

/** Built-in tabs of the task detail page. */
export const DETAIL_TABS = [
  "ticket",
  "decisions",
  "spec",
  "changes",
  "gates",
  "proofs",
  "review",
  "activity",
] as const;
export type DetailTab = (typeof DETAIL_TABS)[number];
export const detailTabSchema = z.enum(DETAIL_TABS, {
  error: `must be one of ${DETAIL_TABS.join(", ")}`,
});

/** Finding severities, most severe first. */
export const SEVERITIES = ["blocker", "major", "minor", "nit"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const severitySchema = z.enum(SEVERITIES, {
  error: `must be one of ${SEVERITIES.join(", ")}`,
});
/** Severities whose findings need a resolution before `review.approved` holds. */
export const MUST_RESOLVE: readonly Severity[] = ["blocker", "major"];

export const VERDICTS = ["approve", "changes-requested"] as const;
export type Verdict = (typeof VERDICTS)[number];
export const verdictSchema = z.enum(VERDICTS, { error: `must be one of ${VERDICTS.join(", ")}` });

export const PR_STATES = ["open", "merged", "closed"] as const;
export type PrState = (typeof PR_STATES)[number];
export const prStateSchema = z.enum(PR_STATES, { error: `must be one of ${PR_STATES.join(", ")}` });

export const CI_STATES = ["passing", "failing", "pending", "unknown"] as const;
export type CiState = (typeof CI_STATES)[number];
export const ciStateSchema = z.enum(CI_STATES, { error: `must be one of ${CI_STATES.join(", ")}` });

/** States herdr reports for an agent. */
export const AGENT_STATES = ["idle", "working", "blocked", "done", "unknown"] as const;
export type AgentState = (typeof AGENT_STATES)[number];
export const agentStateSchema = z.enum(AGENT_STATES, {
  error: `must be one of ${AGENT_STATES.join(", ")}`,
});

/**
 * What fctry drives when herdr is enabled: `herdr`, the terminal multiplexer, or `herdr-app`,
 * the desktop app with its runtime herdr-core (`hc`).
 */
export const HERDR_CLIENTS = ["herdr", "herdr-app"] as const;
export type HerdrClientId = (typeof HERDR_CLIENTS)[number];
export const herdrClientSchema = z.enum(HERDR_CLIENTS, {
  error: `must be one of ${HERDR_CLIENTS.join(", ")}`,
});

/**
 * The agents herdr's `agent start --kind` knows (herdr 0.9): the programs a harness may start
 * with the `herdr` client. herdr-app runs any program.
 */
export const HERDR_AGENT_KINDS = [
  "claude",
  "codex",
  "gemini",
  "cursor",
  "opencode",
  "omp",
  "pi",
  "amp",
  "copilot",
  "droid",
  "devin",
  "agy",
  "cline",
  "mastracode",
  "kimi",
  "kiro",
  "grok",
  "hermes",
  "kilo",
  "qodercli",
  "qwen",
  "letta",
  "maki",
  "muse",
] as const;

export const DECISION_KINDS = ["decision", "term", "adr"] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];
export const decisionKindSchema = z.enum(DECISION_KINDS, {
  error: `must be one of ${DECISION_KINDS.join(", ")}`,
});

/** `builtin` is the `core` plugin; `plugin.add` accepts only `global` and `project`. */
export const PLUGIN_SCOPES = ["builtin", "global", "project"] as const;
export type PluginScope = (typeof PLUGIN_SCOPES)[number];
export const pluginScopeSchema = z.enum(PLUGIN_SCOPES, {
  error: `must be one of ${PLUGIN_SCOPES.join(", ")}`,
});
export const PLUGIN_ADD_SCOPES = ["global", "project"] as const;
export const pluginAddScopeSchema = z.enum(PLUGIN_ADD_SCOPES, {
  error: `must be one of ${PLUGIN_ADD_SCOPES.join(", ")}`,
});

/** The state a plugin is in; the UI renders `needs_approval` as `needs approval`, `error` as `error: <message>`. */
export const PLUGIN_STATES = ["enabled", "disabled", "needs_approval", "error"] as const;
export type PluginState = (typeof PLUGIN_STATES)[number];
export const pluginStateSchema = z.enum(PLUGIN_STATES, {
  error: `must be one of ${PLUGIN_STATES.join(", ")}`,
});

/** What `plugin.scaffold --with` adds to the skeleton. */
export const SCAFFOLD_PARTS = ["skill", "process", "server", "ui", "agent"] as const;
export type ScaffoldPart = (typeof SCAFFOLD_PARTS)[number];
export const scaffoldPartSchema = z.enum(SCAFFOLD_PARTS, {
  error: `must be one of ${SCAFFOLD_PARTS.join(", ")}`,
});

/** `command` calls a command the plugin's `server.mjs` registered instead of a shell. */
export const ACTION_VIAS = ["daemon", "herdr", "command", "agent"] as const;
export type ActionVia = (typeof ACTION_VIAS)[number];
export const actionViaSchema = z.enum(ACTION_VIAS, {
  error: `must be one of ${ACTION_VIAS.join(", ")}`,
});

/**
 * Where an action is offered: on the task's board card, in the header of its detail page, or at
 * the top of the board of its process (a board action runs without a task).
 */
export const ACTION_PLACEMENTS = ["card", "detail", "board"] as const;
export type ActionPlacement = (typeof ACTION_PLACEMENTS)[number];
export const actionPlacementSchema = z.enum(ACTION_PLACEMENTS, {
  error: `must be one of ${ACTION_PLACEMENTS.join(", ")}`,
});

/** A finished gate check. */
export const CHECK_RESULTS = ["pass", "fail", "skip"] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];
/** A check of a run, including the live states before it finishes. */
export const CHECK_STATUSES = ["pass", "fail", "skip", "run", "wait"] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];
export const checkStatusSchema = z.enum(CHECK_STATUSES, {
  error: `must be one of ${CHECK_STATUSES.join(", ")}`,
});

/** The `data-s` state of a lamp. */
export const LAMP_STATES = ["ok", "fail", "skip", "wait", "run"] as const;
export type LampState = (typeof LAMP_STATES)[number];
export const lampStateSchema = z.enum(LAMP_STATES, {
  error: `must be one of ${LAMP_STATES.join(", ")}`,
});

/** Why a gate run started: a task entered a `system` stage, or `gate.run` asked for it. */
export const GATE_TRIGGERS = ["stage", "command"] as const;
export type GateTrigger = (typeof GATE_TRIGGERS)[number];
export const gateTriggerSchema = z.enum(GATE_TRIGGERS, {
  error: `must be one of ${GATE_TRIGGERS.join(", ")}`,
});

export const PROOF_KINDS = ["command", "screenshot", "video"] as const;
export type ProofKind = (typeof PROOF_KINDS)[number];
export const proofKindSchema = z.enum(PROOF_KINDS, {
  error: `must be one of ${PROOF_KINDS.join(", ")}`,
});
export const VISUAL_PROOF_KINDS = ["screenshot", "video"] as const;
export type VisualProofKind = (typeof VISUAL_PROOF_KINDS)[number];
export const visualProofKindSchema = z.enum(VISUAL_PROOF_KINDS, {
  error: `must be one of ${VISUAL_PROOF_KINDS.join(", ")}`,
});
/** File extensions `proof.attach` accepts per kind. */
export const PROOF_EXTENSIONS: Readonly<Record<VisualProofKind, readonly string[]>> = {
  screenshot: ["png", "jpg", "jpeg", "webp", "gif"],
  video: ["mp4", "webm", "mov"],
};
/** Largest file `proof.attach` accepts. */
export const PROOF_MAX_BYTES = 200 * 1024 * 1024;

export const SEMVER_BUMPS = ["patch", "minor", "major", "unknown"] as const;
export type SemverBump = (typeof SEMVER_BUMPS)[number];
export const semverBumpSchema = z.enum(SEMVER_BUMPS, {
  error: `must be one of ${SEMVER_BUMPS.join(", ")}`,
});

export const RESOLVE_ACTIONS = ["retry", "override", "cancel"] as const;
export type ResolveAction = (typeof RESOLVE_ACTIONS)[number];
export const resolveActionSchema = z.enum(RESOLVE_ACTIONS, {
  error: `must be one of ${RESOLVE_ACTIONS.join(", ")}`,
});

export const THEMES = ["paper", "ink"] as const;
export type Theme = (typeof THEMES)[number];

/** Harnesses `fctry skills install` writes for. */
export const INSTALL_HARNESSES = ["claude", "agents"] as const;
export type InstallHarness = (typeof INSTALL_HARNESSES)[number];

/** Correction classes with a fixed meaning. */
export const UNCLASSIFIED = "unclassified";
export const DISMISSED = "dismissed";

export const DEFAULT_PORT = 4780;
export const DEFAULT_HARNESS = "claude";
