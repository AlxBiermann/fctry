import { dashboardSchema } from "@fctry/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_NOW } from "../cards/fixtures.ts";
import type { OnCardAction } from "../cards/index.ts";
import {
  DASHBOARD_FIXTURE,
  EMPTY_DASHBOARD_FIXTURE,
  NO_TASK_DASHBOARD_FIXTURE,
} from "./fixtures.ts";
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

  it("links approvals directly to the run and omits the colon on an empty pause reason", () => {
    const [paused] = DASHBOARD_FIXTURE.needsYou;
    if (paused === undefined) throw new Error("Missing paused task");
    const needsYou = [
      { ...paused, action: "continue", stage: "validating", reason: "  " },
      {
        ...paused,
        taskId: "B-9",
        source: "blocked",
        action: "answer",
        runId: "alpha/beta",
        projectId: "demo",
        reason: "Approval requested: Run tests",
      },
    ] as const;
    render(
      <HomeView
        dashboard={{ ...DASHBOARD_FIXTURE, needsYou: [...needsYou] }}
        now={FIXTURE_NOW}
        copyPrompt
      />,
    );
    expect(screen.getByText("Paused 2 h ago")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Continue task B-18/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Copy prompt/ })).toBeNull();
    expect(screen.getByRole("link", { name: /^Answer in Agents B-9/ }).getAttribute("href")).toBe(
      "/agents?run=alpha%2Fbeta&project=demo",
    );
  });

  it("writes the paused reason with its age and offers Resume agent", () => {
    const onAction = vi.fn<OnCardAction>();
    render(<HomeView dashboard={DASHBOARD_FIXTURE} now={FIXTURE_NOW} onAction={onAction} />);
    expect(
      screen.getByText("Paused 2 h ago: The column layout is done; the Merged rows are next."),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Resume agent B-18 Board columns scroll on small screens",
      }),
    );
    expect(onAction).toHaveBeenCalledWith("B-18", {
      type: "continue",
      paused: true,
      stage: "building",
    });
    // The other rows open through their `Open` link; this one through its title.
    expect(
      screen
        .getByRole("link", { name: "Board columns scroll on small screens" })
        .getAttribute("href"),
    ).toBe("/build/B-18");
    const open = screen.getAllByRole("link", { name: /^Open [A-Z]-/ });
    expect(open.map((a) => a.getAttribute("href"))).toEqual([
      "/build/B-14",
      "/build/B-19",
      "/refine/F-2",
      "/maintain/M-4",
    ]);
  });

  it("names each Open link by its task id and title", () => {
    render(<HomeView dashboard={DASHBOARD_FIXTURE} now={FIXTURE_NOW} />);
    const link = screen.getByRole("link", {
      name: "Open B-14 Retry on timeout for the herdr poll",
    });
    expect(link.getAttribute("href")).toBe("/build/B-14");
    expect(screen.queryByRole("link", { name: "Open" })).toBeNull();
  });

  it("announces rows that arrive while the page is open, politely", () => {
    const first = { ...DASHBOARD_FIXTURE, needsYou: DASHBOARD_FIXTURE.needsYou.slice(0, 2) };
    const { rerender } = render(<HomeView dashboard={first} now={FIXTURE_NOW} />);
    const region = screen.getByRole("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    // The rows present on load are read with the page, not announced.
    expect(region.textContent).toBe("");
    rerender(
      <HomeView
        dashboard={{ ...first, needsYou: DASHBOARD_FIXTURE.needsYou.slice(0, 3) }}
        now={FIXTURE_NOW}
      />,
    );
    expect(region.textContent).toBe(
      "B-14 Retry on timeout for the herdr poll needs you: Review still requests changes after 2 fix rounds",
    );
    rerender(<HomeView dashboard={DASHBOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(region.textContent).toBe("2 more tasks need you: B-19, M-4.");
  });

  it("shows in-flight and waiting counts that filter the area by project", () => {
    render(<HomeView dashboard={DASHBOARD_FIXTURE} now={FIXTURE_NOW} />);
    const cell = screen.getAllByRole("link", { name: "4 in flight 2 waiting" })[0];
    expect(cell?.getAttribute("href")).toBe("/build?project=aletha");
  });

  it("shows the last days and says not measured for figures without a value", () => {
    render(<HomeView dashboard={DASHBOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(screen.getByRole("link", { name: "26 h median lead time" }).getAttribute("href")).toBe(
      "/stats",
    );
    expect(screen.getByRole("link", { name: "60% first-pass review" })).toBeTruthy();
    cleanup();
    render(<HomeView dashboard={EMPTY_DASHBOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(screen.getAllByText("not measured")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "not measured median lead time" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "0 stopped" })).toBeTruthy();
  });

  it("says nothing needs you, and hides open errors, when empty", () => {
    render(<HomeView dashboard={EMPTY_DASHBOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(screen.getByText("Nothing needs you.")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Open errors" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "In flight" })).toBeNull();
  });

  it("offers a project first, without making agent setup a prerequisite", () => {
    render(<HomeView dashboard={EMPTY_DASHBOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(screen.getByRole("link", { name: "Add a project" }).getAttribute("href")).toBe(
      "/projects",
    );
    expect(screen.queryByRole("link", { name: "New task" })).toBeNull();
    const guide = screen.getByRole("region", { name: "Get started" });
    expect(guide.textContent).toContain("save a task with just a title");
    expect(within(guide).getByRole("link", { name: "agents" }).getAttribute("href")).toBe(
      "/settings/agents",
    );
  });

  it("keeps the selected project for the first task and optional setup", () => {
    render(
      <HomeView
        dashboard={{ ...NO_TASK_DASHBOARD_FIXTURE, projectId: "aletha" }}
        now={FIXTURE_NOW}
      />,
    );
    expect(screen.getByRole("link", { name: "New task" }).getAttribute("href")).toBe(
      "/?new=1&project=aletha",
    );
    const guide = screen.getByRole("region", { name: "Get started" });
    expect(guide.textContent).toContain("plan an idea, fix a bug or build from a spec");
    expect(within(guide).getByRole("link", { name: "project gate" }).getAttribute("href")).toBe(
      "/projects?project=aletha",
    );
    expect(screen.getByRole("heading", { name: "In flight" })).toBeTruthy();
  });

  it("keeps New task on a busy dashboard without the starter guide", () => {
    render(<HomeView dashboard={DASHBOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(screen.queryByRole("region", { name: "Get started" })).toBeNull();
    expect(screen.getByRole("link", { name: "New task" }).getAttribute("href")).toBe("/?new=1");
  });

  it("truncates a long project name in the in-flight table, keeping it as the tooltip", () => {
    const long = "p".repeat(160);
    const row = NO_TASK_DASHBOARD_FIXTURE.inFlight[0];
    if (row === undefined) throw new Error("no row");
    render(
      <HomeView
        dashboard={{ ...DASHBOARD_FIXTURE, inFlight: [{ ...row, projectName: long }] }}
        now={FIXTURE_NOW}
      />,
    );
    expect(screen.getByText(long).getAttribute("title")).toBe(long);
  });

  it("links open errors to Corrections", () => {
    render(<HomeView dashboard={DASHBOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(screen.getByText("3 errors are open.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Corrections" }).getAttribute("href")).toBe(
      "/corrections",
    );
  });
});
