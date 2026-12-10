import { dashboardSchema } from "@fctry/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_NOW } from "../cards/fixtures.ts";
import type { OnCardAction } from "../cards/index.ts";
import { DASHBOARD_FIXTURE, EMPTY_DASHBOARD_FIXTURE } from "./fixtures.ts";
import { HomeView } from "./HomeView.tsx";

afterEach(cleanup);

describe("dashboard fixtures", () => {
  it.each([
    ["full", DASHBOARD_FIXTURE],
    ["empty", EMPTY_DASHBOARD_FIXTURE],
  ])("%s parses with dashboardSchema", (_name, dashboard) => {
    expect(dashboardSchema.parse(dashboard)).toEqual(dashboard);
  });
});

describe("HomeView", () => {
  it("lists Needs you first, in spec order: needs human, blocked, awaiting, paused", () => {
    render(<HomeView dashboard={DASHBOARD_FIXTURE} now={FIXTURE_NOW} />);
    const regions = screen.getAllByRole("heading", { level: 2 }).map((node) => node.textContent);
    expect(regions).toEqual(["Needs you", "In flight", "Last 7 days", "Open errors"]);
    const rows = within(screen.getByRole("list", { name: "Needs you" })).getAllByRole("listitem");
    const ids = rows.map((row) => row.querySelector(".mono")?.textContent);
    expect(ids).toEqual(["B-14", "B-19", "F-2", "M-4", "B-18"]);
  });

  it("writes the paused reason with its age and offers Continue task", () => {
    const onAction = vi.fn<OnCardAction>();
    render(<HomeView dashboard={DASHBOARD_FIXTURE} now={FIXTURE_NOW} onAction={onAction} />);
    expect(
      screen.getByText("Paused 2 h ago: The column layout is done; the Merged rows are next."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue task" }));
    expect(onAction).toHaveBeenCalledWith("B-18", { type: "continue" });
    const open = screen.getAllByRole("link", { name: "Open" }).map((a) => a.getAttribute("href"));
    expect(open).toEqual(["/build/B-14", "/build/B-19", "/refine/F-2", "/maintain/M-4"]);
  });

  it("shows in-flight and waiting counts that filter the area by project", () => {
    render(<HomeView dashboard={DASHBOARD_FIXTURE} now={FIXTURE_NOW} />);
    const cell = screen.getAllByRole("link", { name: "4 in flight 2 waiting" })[0];
    expect(cell?.getAttribute("href")).toBe("/build?project=aletha");
  });

  it("shows the last days and leaves unmeasured figures empty", () => {
    render(<HomeView dashboard={DASHBOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(screen.getByRole("link", { name: "26 h median lead time" }).getAttribute("href")).toBe(
      "/stats",
    );
    expect(screen.getByRole("link", { name: "60% first-pass review" })).toBeTruthy();
    cleanup();
    render(<HomeView dashboard={EMPTY_DASHBOARD_FIXTURE} now={FIXTURE_NOW} />);
    const unmeasured = screen.getAllByTitle("not measured");
    expect(unmeasured).toHaveLength(2);
    for (const node of unmeasured) expect(node.textContent).toBe("not measured");
  });

  it("says nothing needs you, and hides open errors, when empty", () => {
    render(<HomeView dashboard={EMPTY_DASHBOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(screen.getByText("Nothing needs you.")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Open errors" })).toBeNull();
    expect(
      screen.getByText('No project yet. Add one with "fctry project add <path>".'),
    ).toBeTruthy();
  });

  it("links open errors to Corrections", () => {
    render(<HomeView dashboard={DASHBOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(screen.getByText("3 errors are open.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Corrections" }).getAttribute("href")).toBe(
      "/corrections",
    );
  });
});
