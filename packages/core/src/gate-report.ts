import type { CheckResult } from "./enums.ts";
import { sha256Hex } from "./spec.ts";

/** A finished check as the report prints it. */
export interface ReportCheck {
  id: string;
  status: CheckResult;
  lines: readonly string[];
  fix: string | null;
}

/** The ids of the failed checks, in run order. */
export function failedCheckIds(checks: readonly ReportCheck[]): string[] {
  return checks.filter((check) => check.status === "fail").map((check) => check.id);
}

/**
 * The gate report: `✔ <id>` for a passed or skipped check, `✖ <id>` followed by its lines and
 * `fix: <text>` for a failed one; the last line is `gate: GREEN` or `gate: RED (<ids>)`.
 */
export function formatGateReport(checks: readonly ReportCheck[]): string {
  const lines: string[] = [];
  for (const check of checks) {
    if (check.status !== "fail") {
      lines.push(`✔ ${check.id}`);
      continue;
    }
    lines.push(`✖ ${check.id}`, ...check.lines);
    if (check.fix !== null) lines.push(`fix: ${check.fix}`);
  }
  const failed = failedCheckIds(checks);
  lines.push(failed.length === 0 ? "gate: GREEN" : `gate: RED (${failed.join(", ")})`);
  return lines.join("\n");
}

/** Durations and clock times differ between otherwise identical gate runs. */
const VOLATILE = /\d+(\.\d+)?\s?(ms|s)\b|\d{1,2}:\d{2}:\d{2}(\.\d+)?/g;

/** The report with durations and clock times replaced by `<t>`: what two red rounds compare. */
export function normalizeReport(report: string): string {
  return report.replace(VOLATILE, "<t>");
}

/** The sha256 of the normalised report (`tasks.last_red_hash`). */
export function reportHash(report: string): string {
  return sha256Hex(normalizeReport(report));
}
