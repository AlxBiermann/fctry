import type { AgentLog, AgentRun, RuntimeCapabilities, TaskSummary } from "@fctry/core";

const AT = "2026-12-13T09:40:00.000Z";

/** What an ACP agent supports: approvals, interrupt and stop; no steering mid-turn. */
const ACP: RuntimeCapabilities = {
  resume: true,
  streaming: true,
  steering: false,
  followUp: true,
  approvals: true,
  terminalAttach: false,
  interrupt: true,
  stop: true,
};

/** Pi over RPC: steering and follow-ups while it works, no approvals, no session load. */
const PI: RuntimeCapabilities = {
  ...ACP,
  resume: false,
  steering: true,
  followUp: true,
  approvals: false,
};

/** herdr: a terminal to show, interrupt and stop; its live state may be unknown. */
const HERDR: RuntimeCapabilities = {
  resume: false,
  streaming: false,
  steering: false,
  followUp: false,
  approvals: false,
  terminalAttach: true,
  interrupt: true,
  stop: true,
};

export function runFixture(init: Partial<AgentRun> & Pick<AgentRun, "id" | "taskId">): AgentRun {
  return {
    projectId: "aletha",
    title: "Retry on timeout",
    role: "worker",
    runtime: "acp",
    harness: "claude-agent-acp",
    launch: null,
    model: null,
    effort: null,
    cwd: "/r/aletha/.worktrees/B-14",
    factorySessionId: null,
    attachedAt: AT,
    externalSessionId: null,
    state: "idle",
    startedAt: AT,
    lastSeenAt: AT,
    endedAt: null,
    error: null,
    permissions: [],
    capabilities: ACP,
    ...init,
  };
}

/** Newest first, as `agent.list` answers. */
export const runsFixture: AgentRun[] = [
  runFixture({
    id: "run-14",
    taskId: "B-14",
    state: "blocked",
    externalSessionId: "sess-acp-1",
    permissions: [
      {
        requestId: "perm-1",
        title: "Run pnpm test in /r/aletha/.worktrees/B-14",
        options: [
          { id: "allow-once", name: "Allow once", kind: "allow_once" },
          { id: "reject-once", name: "Reject", kind: "reject_once" },
        ],
      },
    ],
  }),
  runFixture({
    id: "run-12",
    taskId: "B-12",
    title: "Board columns",
    runtime: "pi",
    harness: "pi --mode rpc",
    state: "working",
    capabilities: PI,
  }),
  runFixture({
    id: "run-2",
    taskId: "F-2",
    title: "Stats window",
    role: "reviewer",
    runtime: "herdr",
    harness: "claude",
    state: "unknown",
    capabilities: HERDR,
  }),
  runFixture({
    id: "run-9",
    taskId: "B-9",
    title: "Docs links",
    state: "stopped",
    endedAt: AT,
  }),
];

export const logsFixture: AgentLog[] = [
  { at: AT, kind: "prompt", text: "Start B-14 and follow the build skill." },
  { at: AT, kind: "message", text: "Reading the spec of B-14." },
  { at: AT, kind: "tool", text: "read packages/api/src/retry.ts" },
  { at: AT, kind: "error", text: "pnpm test exited with 1" },
];

/** A task in an agent stage of a worker unless `init` says otherwise. */
export function taskFixture(
  init: Pick<TaskSummary, "id" | "title" | "kind" | "stage" | "status"> &
    Partial<
      Pick<TaskSummary, "agent" | "agentRole" | "agentRuntime" | "stageDriver" | "stageTitle">
    >,
): TaskSummary {
  return {
    agentRole: "worker",
    stageDriver: "agent",
    project_id: "aletha",
    process_id: `core/${init.kind}`,
    priority: 2,
    ticket: null,
    input: null,
    spec_frozen_hash: null,
    spec_frozen_at: null,
    worktree_path: null,
    branch: null,
    base_ref: null,
    pr: null,
    agent: null,
    fix_rounds: 0,
    red_rounds: 0,
    last_red_hash: null,
    needs_human_reason: null,
    parent_task_id: null,
    created_at: AT,
    updated_at: AT,
    started_at: null,
    finished_at: null,
    ...init,
  };
}

export const tasksFixture: TaskSummary[] = [
  taskFixture({
    id: "B-14",
    title: "Retry on timeout",
    kind: "build",
    stage: "building",
    status: "active",
    agent: { label: "Worker", harness: "claude", runId: "run-14" },
  }),
  taskFixture({
    id: "B-12",
    title: "Board columns",
    kind: "build",
    stage: "building",
    status: "active",
    agent: { label: "Worker", harness: "pi", runId: "run-12" },
  }),
  taskFixture({
    id: "F-2",
    title: "Stats window",
    kind: "refine",
    stage: "drafting",
    status: "active",
    agentRole: "reviewer",
    agent: { label: "Reviewer", harness: "claude", runId: "run-2" },
  }),
  taskFixture({
    id: "B-20",
    title: "Export CSV",
    kind: "build",
    stage: "ready",
    status: "active",
    stageDriver: "human",
  }),
  taskFixture({
    id: "B-9",
    title: "Docs links",
    kind: "build",
    stage: "building",
    status: "paused",
  }),
];
