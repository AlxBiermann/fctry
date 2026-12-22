import { statsSchema } from "@fctry/core";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { emptyStatsFixture, statsFixture } from "./fixtures.ts";
import { formatHours } from "./format.ts";
import { StatsPage } from "./StatsPage.tsx";

afterEach(cleanup);

function renderStats(stats = statsFixture) {
  return render(<StatsPage stats={stats} onPeriodChange={() => undefined} />);
}

function table(caption: string): HTMLElement {
  const element = screen.getByText(caption, { selector: "caption" }).closest("table");
  if (element === null) throw new Error(`no table ${caption}`);
  return element;
}

function row(caption: string, label: string): HTMLElement {
  const cell = within(table(caption)).getByText(label);
  const tr = cell.closest("tr");
  if (tr === null) throw new Error(`no row ${label}`);
  return tr;
}

describe("StatsPage", () => {
  it("the fixtures parse with the core schema", () => {
    expect(() => statsSchema.parse(statsFixture)).not.toThrow();
    expect(() => statsSchema.parse(emptyStatsFixture)).not.toThrow();
  });

  it("writes not measured in place of a null figure, never a zero or a bar", () => {
    renderStats();
    const coverage = row("Review, stop, proof and pause figures", "Proof coverage");
    const [, value, bar] = Array.from(coverage.querySelectorAll("td"));
    expect(value?.textContent).toBe("not measured");
    expect(bar?.textContent).toBe("");
    expect(coverage.querySelector('[role="img"]')).toBeNull();
  });

  it("renders a measured rate as a percentage with a bar", () => {
    renderStats();
    const lint = row("Red rate per gate check", "lint");
    expect(lint.textContent).toContain("31%");
    expect(within(lint).getByRole("img", { name: "lint red rate: 31%" })).toBeTruthy();
  });

  it("keeps rows with too few samples out of the tables, closed below them with their counts", () => {
    renderStats();
    expect(within(table("Red rate per gate check")).queryByText("dependabot:audit")).toBeNull();
    const audit = row("Red rate per gate check, not measured", "dependabot:audit");
    expect(Array.from(audit.querySelectorAll("td"), (cell) => cell.textContent)).toEqual([
      "dependabot:audit",
      "4",
    ]);
    const disclosure = screen.getByText("1 check not measured").closest("details");
    expect(disclosure?.open).toBe(false);
    expect(disclosure?.contains(audit)).toBe(true);
    expect(screen.getByText("1 process not measured")).toBeTruthy();
    expect(screen.getByText("1 stage not measured")).toBeTruthy();
  });

  it("says so when no row of a table has enough samples", () => {
    renderStats({
      ...statsFixture,
      stageTime: statsFixture.stageTime.map((stage) => ({ ...stage, n: 2, medianHours: null })),
    });
    expect(screen.getByText("No stage had 5 stays in the last 30 days.")).toBeTruthy();
    expect(screen.getByText("5 stages not measured")).toBeTruthy();
    expect(row("Median time per stage, not measured", "Building").textContent).toBe(
      "BuildBuilding2",
    );
  });

  it("names stages by title in body type and falls back to the id", () => {
    renderStats();
    const pr = row("Median time per stage", "PR");
    expect(pr.textContent).toContain("18 h");
    expect(screen.queryByText("pr")).toBeNull();
    const grilling = screen.getByText("grilling");
    expect(grilling.closest("code, .mono")).toBeNull();
  });

  it("names processes by title and falls back to the id in mono", () => {
    renderStats();
    expect(row("Lead time per process", "Build").textContent).toContain("5.4 h");
    const maintain = within(table("Lead time per process, not measured")).getByText(
      "core/maintain",
    );
    expect(maintain.closest(".mono")).not.toBeNull();
    expect(screen.queryByText("core/build")).toBeNull();
  });

  it("shows the process once per group of stages and keeps it for every row", () => {
    renderStats();
    const builds = within(table("Median time per stage")).getAllByText("Build");
    expect(builds).toHaveLength(4);
    expect(builds.filter((cell) => cell.closest(".visually-hidden") === null)).toHaveLength(1);
    expect(row("Median time per stage", "Validating").textContent).toContain("Build");
  });

  it("states the empty sections with the period", () => {
    renderStats(emptyStatsFixture);
    expect(screen.getAllByText("No task finished in the last 7 days.")).toHaveLength(2);
    expect(screen.getByText("No gate ran in the last 7 days.")).toBeTruthy();
  });
});

describe("formatHours", () => {
  it("picks the unit that reads best", () => {
    expect(formatHours(0.15)).toBe("9 min");
    expect(formatHours(2.25)).toBe("2.3 h");
    expect(formatHours(3)).toBe("3 h");
    expect(formatHours(31)).toBe("31 h");
    expect(formatHours(52)).toBe("2.2 d");
  });
});
