import { statsSchema } from "@fctry/core";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  emptyStatsFixture,
  stageTitlesFixture,
  statsFixture,
  statsProjectsFixture,
} from "./fixtures.ts";
import { formatHours } from "./format.ts";
import { StatsPage } from "./StatsPage.tsx";

afterEach(cleanup);

function renderStats(stats = statsFixture) {
  return render(
    <StatsPage
      stats={stats}
      projects={statsProjectsFixture}
      onProjectChange={() => undefined}
      onPeriodChange={() => undefined}
    />,
  );
}

function row(table: string, label: string): HTMLElement {
  const caption = screen.getByText(table, { selector: "caption" });
  const element = caption.closest("table");
  if (element === null) throw new Error(`no table ${table}`);
  const cell = within(element).getByText(label);
  const tr = cell.closest("tr");
  if (tr === null) throw new Error(`no row ${label}`);
  return tr;
}

describe("StatsPage", () => {
  it("the fixtures parse with the core schema", () => {
    expect(() => statsSchema.parse(statsFixture)).not.toThrow();
    expect(() => statsSchema.parse(emptyStatsFixture)).not.toThrow();
  });

  it("renders a null figure as an empty cell titled not measured, never as zero", () => {
    renderStats();
    const coverage = row("Review, escalation, proof and pause figures", "Proof coverage");
    const [, value, bar] = Array.from(coverage.querySelectorAll("td"));
    for (const cell of [value, bar]) {
      expect(cell?.querySelector('[title="not measured"]')).not.toBeNull();
      // Only the visually hidden word: nothing is drawn, and no zero is claimed.
      expect(cell?.querySelector('[role="img"]')).toBeNull();
      expect(cell?.textContent).toBe("not measured");
    }
  });

  it("renders a measured rate as a percentage with a bar", () => {
    renderStats();
    const lint = row("Red rate per gate check", "lint");
    expect(lint.textContent).toContain("31%");
    expect(within(lint).getByRole("img", { name: "lint red rate: 31%" })).toBeTruthy();
    const audit = row("Red rate per gate check", "dependabot:audit");
    expect(audit.querySelectorAll('[title="not measured"]')).toHaveLength(2);
  });

  it("names stages by title and falls back to the id when no title is known", () => {
    render(
      <StatsPage
        stats={statsFixture}
        projects={statsProjectsFixture}
        onProjectChange={() => undefined}
        onPeriodChange={() => undefined}
        stageTitles={{ "core/build": stageTitlesFixture["core/build"] ?? {} }}
      />,
    );
    expect(row("Median time per stage", "PR").textContent).toContain("18 h");
    expect(screen.queryByText("pr")).toBeNull();
    expect(screen.getByText("grilling", { selector: "code" })).toBeTruthy();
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
