import { z } from "zod";
import { AREAS, areaSchema } from "../enums.ts";
import { pluginRefSchema, projectIdSchema } from "../ids.ts";
import { boardSchema, dashboardSchema, statsSchema } from "../schemas/views.ts";
import type { AttentionRow, Board, Dashboard } from "../schemas/views.ts";
import { statsDaysSchema } from "../stats.ts";
import { commandGroup, defineCommand, textTable } from "./define.ts";

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${String(count)} ${count === 1 ? one : many}`;

/** The `Needs you` rows as a table under a heading. */
function needsYouText(rows: readonly AttentionRow[]): string {
  return [
    `Needs you (${String(rows.length)})`,
    textTable(
      ["id", "project", "title", "reason"],
      rows.map((row) => [row.taskId, row.projectId, row.title, row.reason]),
      "Nothing needs you.",
    ),
  ].join("\n");
}

/** `dashboard get --output text`: needs you, in flight per project and area, the last days. */
export function dashboardText(dashboard: Dashboard): string {
  const last = dashboard.lastDays;
  const rate = last.firstPassReviewRate;
  const lead = last.medianLeadTimeHours;
  return [
    needsYouText(dashboard.needsYou),
    "",
    "In flight (waiting)",
    textTable(
      ["project", ...AREAS],
      dashboard.inFlight.map((row) => [
        row.projectId,
        ...AREAS.map(
          (area) => `${String(row.cells[area].inFlight)} (${String(row.cells[area].waiting)})`,
        ),
      ]),
      "No project yet.",
    ),
    "",
    `Last ${String(last.days)} days: ${String(last.merged)} merged, median lead time ${
      lead === null ? "not measured" : `${lead.toFixed(1)} h`
    }, first-pass review ${rate === null ? "not measured" : `${String(Math.round(rate * 100))} %`}, ${String(last.escalated)} escalated`,
    ...(dashboard.openErrors > 0
      ? [`${plural(dashboard.openErrors, "open error")}: fctry error list`]
      : []),
  ].join("\n");
}

/** `board get --output text`: the summary line, needs you, then each column with its cards. */
export function boardText(board: Board): string {
  const { summary } = board;
  const lines = [
    `${board.area.charAt(0).toUpperCase()}${board.area.slice(1)} board, process ${board.process}${board.projectId === null ? "" : `, project ${board.projectId}`}`,
    `${String(summary.needsYou)} need you  ${String(summary.inFlight)} in flight  ${String(summary.finishedLast7Days)} finished in 7 days`,
  ];
  if (board.needsYou.length > 0) lines.push("", needsYouText(board.needsYou));
  for (const column of board.columns) {
    lines.push(
      "",
      `${column.stage.title} (${String(column.cards.length)})`,
      textTable(
        ["id", "project", "status", "title"],
        column.cards.map((card) => [card.id, card.projectId, card.status, card.title]),
        "No tasks.",
      ),
    );
  }
  return lines.join("\n");
}

export const viewCommands = commandGroup(
  defineCommand({
    name: "dashboard.get",
    description:
      "Home: what needs the human, tasks in flight per project and area, the last 7 days.",
    input: z.strictObject({
      project: projectIdSchema
        .optional()
        .describe("A project id to filter by; all projects without it"),
    }),
    output: dashboardSchema,
    text: dashboardText,
    mcp: false,
  }),
  defineCommand({
    name: "board.get",
    description: "One area's board: the columns of the selected process with their cards.",
    input: z.strictObject({
      area: areaSchema.describe("The area: review, refine, build or maintain"),
      project: projectIdSchema
        .optional()
        .describe("A project id to filter by; all projects without it"),
      process: pluginRefSchema
        .optional()
        .describe("The process ref, like core/build; the area's first process without it"),
    }),
    output: boardSchema,
    text: boardText,
    mcp: false,
    positional: ["area"],
  }),
  defineCommand({
    name: "stats.get",
    description:
      "Flow statistics over the last days (default 30): throughput, lead time, stage time, review, escalation, gate and proof rates.",
    input: z.strictObject({
      project: projectIdSchema
        .optional()
        .describe("A project id to filter by; all projects without it"),
      days: statsDaysSchema.default(30).describe("UTC days to look back (1–366); default 30"),
    }),
    output: statsSchema,
    mcp: true,
  }),
);
