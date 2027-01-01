import { z } from "zod";
import { pluginRefSchema, projectIdSchema, slugSchema, taskIdSchema } from "../ids.ts";
import {
  agentDestinationSchema,
  agentLogSchema,
  agentRunSchema,
  type AgentRun,
} from "../schemas/agent-run.ts";
import { commandTextSchema, nonBlankSchema } from "../schemas/common.ts";
import { commandGroup, defineCommand, textTable } from "./define.ts";

const operator = { human: true, mcp: false } as const;
const id = taskIdSchema.describe("Task id, like B-14");
const target = z.strictObject({
  id,
  runId: nonBlankSchema
    .optional()
    .describe("Target this run of the task instead of its current role"),
});
const message = target.extend({ message: commandTextSchema.describe("Message to the agent") });
const steering = commandTextSchema.optional().describe("Instructions to add to the first prompt");

function summary(run: AgentRun): string {
  return `${run.taskId} ${run.role} (${run.harness}, ${run.runtime}): ${run.state} [${run.id}]`;
}

const control = { ...operator, positional: ["id"], output: agentRunSchema, text: summary };
const send = { ...control, positional: ["id", "message"], input: message };

export const agentCommands = commandGroup(
  defineCommand({
    ...operator,
    name: "agent.list",
    description: "List live and recent agent runs, newest first.",
    input: z.strictObject({
      project: projectIdSchema.optional().describe("Only runs in this project"),
      id: taskIdSchema.optional().describe("Only runs for this task"),
    }),
    output: z.array(agentRunSchema),
    text: (runs) =>
      textTable(
        ["Task", "Role", "Harness", "Runtime", "State", "Run"],
        runs.map((run) => [run.taskId, run.role, run.harness, run.runtime, run.state, run.id]),
      ),
  }),
  defineCommand({
    ...operator,
    name: "agent.inspect",
    description: "Show an agent run, pending permissions and recent output.",
    positional: ["id"],
    input: target,
    output: z.strictObject({ run: agentRunSchema, logs: z.array(agentLogSchema) }),
    text: ({ run, logs }) =>
      [
        summary(run),
        run.cwd,
        `Last seen: ${run.lastSeenAt}`,
        ...(run.t3 ? [`T3 Code: ${run.t3.link ?? run.t3.threadId}`] : []),
        ...logs.map((line) => `${line.at} ${line.kind}: ${line.text}`),
        ...(run.t3?.approval ? ["Review the pending permission in T3 Code."] : []),
        ...(run.t3?.question
          ? [
              `Request: ${run.t3.question.requestId}`,
              ...run.t3.question.questions.flatMap((question) => [
                `${question.id}: ${question.question}`,
                ...question.options.map(
                  (option) => `  ${option.value ?? option.label} — ${option.description}`,
                ),
              ]),
            ]
          : []),
        ...run.permissions.map(
          (p) =>
            `${p.requestId}: ${p.title}\n${p.options.map((o) => `  ${o.id}: ${o.name} (${o.kind})`).join("\n")}`,
        ),
      ]
        .join("\n")
        .replace(/[^\P{Cc}\n\t]/gu, ""),
  }),
  defineCommand({
    ...control,
    name: "agent.start",
    description: "Launch the agent configured for the task's current role.",
    input: z.strictObject({
      id,
      launcher: z
        .string()
        .pipe(z.union([slugSchema, pluginRefSchema]))
        .optional()
        .describe("Launcher id or <plugin>/<launcher>"),
      steering,
      expectedAgent: agentDestinationSchema
        .optional()
        .describe("Reject a changed agent role or runtime"),
    }),
  }),
  defineCommand({
    ...send,
    name: "agent.prompt",
    description: "Send a new prompt to an idle agent.",
  }),
  defineCommand({
    ...send,
    name: "agent.steer",
    description: "Redirect a running turn when supported.",
  }),
  defineCommand({
    ...send,
    name: "agent.follow-up",
    description: "Queue a message after the running turn when supported.",
  }),
  defineCommand({
    ...control,
    name: "agent.answer",
    description:
      "Answer an agent's pending questions on this exact run. Permissions stay in T3 Code.",
    input: target.extend({
      runId: nonBlankSchema.describe("The live run shown by agent inspect"),
      requestId: nonBlankSchema.describe("The question request shown on that run"),
      answers: z
        .record(nonBlankSchema, z.union([commandTextSchema, z.array(commandTextSchema)]))
        .describe("Answers keyed by question id. Give multiple selections as a list."),
    }),
    positional: ["id", "runId", "requestId"],
  }),
  defineCommand({
    ...control,
    name: "agent.respond",
    description: "Answer a pending agent permission request with one of its exact options.",
    input: target.extend({
      runId: nonBlankSchema.describe(
        "Run id from agent inspect; request numbers can repeat after restart",
      ),
      requestId: nonBlankSchema.describe("Pending permission request id from agent inspect"),
      optionId: nonBlankSchema.describe("Id of the selected permission option"),
    }),
    positional: ["id", "requestId", "optionId"],
  }),
  defineCommand({
    ...control,
    name: "agent.interrupt",
    input: target,
    description: "Interrupt the current turn without pausing the task.",
  }),
  defineCommand({
    ...control,
    name: "agent.pause",
    input: target,
    description: "Ask the agent to leave a handover before stopping.",
  }),
  defineCommand({
    ...control,
    name: "agent.resume",
    input: target.extend({
      steering,
      pausedStage: slugSchema
        .optional()
        .describe("Require the task to still be paused in this stage"),
    }),
    description: "Resume the agent, or continue a paused gate or human decision without one.",
    output: agentRunSchema.nullable(),
    text: (run) => (run === null ? "Task continued without an agent." : summary(run)),
  }),
  defineCommand({
    ...control,
    name: "agent.detach",
    input: target.extend({
      runId: nonBlankSchema.describe("The unreachable T3 Code run shown by agent inspect"),
    }),
    positional: ["id", "runId"],
    description: "Release an unreachable T3 Code run locally. The thread may still be running.",
  }),
  defineCommand({
    ...control,
    name: "agent.stop",
    input: target,
    description: "Stop the agent without changing task status or creating a handover.",
  }),
);
