import { describe, expect, it } from "vitest";
import { failedCheckIds, formatGateReport, normalizeReport, reportHash } from "./gate-report.ts";

describe("formatGateReport", () => {
  it("prints passes and skips as ✔, failures with their lines and fix, and a RED last line", () => {
    const report = formatGateReport([
      { id: "lint", status: "pass", lines: [], fix: null },
      { id: "types", status: "skip", lines: [], fix: null },
      { id: "ok-file", status: "fail", lines: ["exit 1"], fix: null },
      { id: "dep:audit", status: "fail", lines: ["1 high", "2 low"], fix: "pnpm audit --fix" },
      { id: "proofs", status: "pass", lines: [], fix: null },
    ]);
    expect(report).toBe(
      [
        "✔ lint",
        "✔ types",
        "✖ ok-file",
        "exit 1",
        "✖ dep:audit",
        "1 high",
        "2 low",
        "fix: pnpm audit --fix",
        "✔ proofs",
        "gate: RED (ok-file, dep:audit)",
      ].join("\n"),
    );
  });

  it("ends GREEN when nothing failed", () => {
    expect(formatGateReport([{ id: "lint", status: "pass", lines: [], fix: "x" }])).toBe(
      "✔ lint\ngate: GREEN",
    );
    expect(formatGateReport([])).toBe("gate: GREEN");
  });

  it("lists the failed ids in run order", () => {
    expect(
      failedCheckIds([
        { id: "b", status: "fail", lines: [], fix: null },
        { id: "a", status: "pass", lines: [], fix: null },
        { id: "c", status: "fail", lines: [], fix: null },
      ]),
    ).toEqual(["b", "c"]);
  });
});

describe("normalizeReport and reportHash", () => {
  it("replaces durations and clock times by <t>", () => {
    expect(
      normalizeReport("✖ test\n3 passed in 1.42s (12 ms)\nat 09:14:03.120 and 2 s\nfile2.ts:12:4"),
    ).toBe("✖ test\n3 passed in <t> (<t>)\nat <t> and <t>\nfile2.ts:12:4");
  });

  it("hashes two runs that differ only in timing alike, and different failures apart", () => {
    const first = "✖ test\ntook 1.2s at 10:00:01\ngate: RED (test)";
    const second = "✖ test\ntook 3.9s at 10:05:44\ngate: RED (test)";
    const other = "✖ test\nexpected 2\ngate: RED (test)";
    expect(reportHash(first)).toBe(reportHash(second));
    expect(reportHash(first)).not.toBe(reportHash(other));
    expect(reportHash(first)).toMatch(/^[0-9a-f]{64}$/);
  });
});
