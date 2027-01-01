import { boardSchema, type TaskSummary } from "@fctry/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CARD_FIXTURES, FIXTURE_NOW, ago } from "../cards/fixtures.ts";
import { AreaBoard, FILTERED_EMPTY } from "./AreaBoard.tsx";
import { CancelledTasks } from "./CancelledTasks.tsx";
import { emptyColumnText } from "./emptyText.ts";
import { cardMatches } from "./filter.ts";
import {
  BUILD_BOARD_FIXTURE,
  EMPTY_BUILD_BOARD_FIXTURE,
  IMPROVE_BOARD_FIXTURE,
  MAINTAIN_BOARD_FIXTURE,
  REFINE_BOARD_FIXTURE,
  REVIEW_BOARD_FIXTURE,
} from "./fixtures.ts";

afterEach(cleanup);

function column(name: string): HTMLElement {
  return screen.getByRole("region", { name: new RegExp(`^${name} \\d+$`) });
}

/** The task ids of the cards a column shows. */
function idsIn(name: string): string[] {
  return within(column(name))
    .queryAllByRole("listitem")
    .map((item) => item.querySelector(".mono")?.textContent ?? "");
}

function filterField(): HTMLInputElement {
  return screen.getByRole<HTMLInputElement>("searchbox", { name: "Filter cards" });
}

describe("board filter", () => {
  it("finds workers by the runtime name displayed by a plugin", () => {
    expect(
      cardMatches(
        {
          ...CARD_FIXTURES.working,
          agent: {
            label: "agent",
            harness: "node",
            herdrName: null,
            state: null,
            run: { role: "worker", runtime: "plugin/desk", approval: false },
          },
        },
        "Worker on Workbench",
        "agent",
        [{ id: "plugin/desk", name: "Workbench" }],
      ),
    ).toBe(true);
  });

  it("matches id, title, agent and status, every word, ignoring case", () => {
    expect(cardMatches(CARD_FIXTURES.working, "b-17")).toBe(true);
    expect(cardMatches(CARD_FIXTURES.working, "machine LAMP")).toBe(true);
    expect(cardMatches(CARD_FIXTURES.working, "lamp sidebar")).toBe(false);
    expect(cardMatches(CARD_FIXTURES.working, "claude-code")).toBe(true);
    expect(
      cardMatches(
        {
          ...CARD_FIXTURES.working,
          agent: {
            label: "agent",
            harness: "node",
            herdrName: null,
            state: null,
            run: { role: "worker", runtime: "acp", approval: false },
          },
        },
        "Worker on ACP",
      ),
    ).toBe(true);
    expect(cardMatches(CARD_FIXTURES.stale, "claude")).toBe(false);
    expect(cardMatches(CARD_FIXTURES.paused, "paused")).toBe(true);
    expect(cardMatches(CARD_FIXTURES.escalated, "needs human")).toBe(true);
    expect(cardMatches(CARD_FIXTURES.spec, "needs you")).toBe(true);
    expect(cardMatches(CARD_FIXTURES.working, "needs you")).toBe(false);
    expect(cardMatches(CARD_FIXTURES.blocked, "blocked")).toBe(true);
    expect(cardMatches(CARD_FIXTURES.working, "  ")).toBe(true);
  });

  it("narrows the columns as you type and reports the change", () => {
    const onFilterChange = vi.fn<(filter: string) => void>();
    render(
      <AreaBoard board={BUILD_BOARD_FIXTURE} now={FIXTURE_NOW} onFilterChange={onFilterChange} />,
    );
    fireEvent.change(filterField(), { target: { value: "paused" } });
    expect(onFilterChange).toHaveBeenLastCalledWith("paused");
    expect(idsIn("Building")).toEqual(["B-18"]);
    expect(within(column("Ready")).getByText(FILTERED_EMPTY)).toBeTruthy();
    expect(screen.getByText("1 card matches the filter.")).toBeTruthy();
    fireEvent.change(filterField(), { target: { value: "claude" } });
    expect(idsIn("Building")).not.toContain("B-20");
    fireEvent.change(filterField(), { target: { value: "" } });
    expect(idsIn("Building")).toContain("B-20");
    expect(screen.queryByText(/the filter\.$/)).toBeNull();
  });

  it("finds detached agent stages and stale cards by the words shown on the card", () => {
    render(<AreaBoard board={BUILD_BOARD_FIXTURE} now={FIXTURE_NOW} />);
    fireEvent.change(filterField(), { target: { value: "No agent attached" } });
    expect(idsIn("Building")).toEqual(["B-20"]);
    expect(idsIn("PR")).toEqual(["B-9", "B-8"]);
    expect(screen.getAllByText("No agent")).toHaveLength(3);
    fireEvent.change(filterField(), { target: { value: "No agent" } });
    expect(screen.getByText("3 cards match the filter.")).toBeTruthy();
    fireEvent.change(filterField(), { target: { value: "attached stale" } });
    expect(idsIn("Building")).toEqual(["B-20"]);
    expect(idsIn("PR")).toEqual([]);
  });

  it("opens with the filter from the URL and says when nothing matches", () => {
    render(<AreaBoard board={BUILD_BOARD_FIXTURE} now={FIXTURE_NOW} filter="zzz" />);
    expect(filterField().value).toBe("zzz");
    expect(screen.getByText('No card matches "zzz".')).toBeTruthy();
    expect(idsIn("Building")).toEqual([]);
  });

  it("clears with Escape and is focused by / unless a field has the focus", () => {
    render(<AreaBoard board={BUILD_BOARD_FIXTURE} now={FIXTURE_NOW} filter="b-17" />);
    fireEvent.keyDown(filterField(), { key: "Escape" });
    expect(filterField().value).toBe("");
    filterField().blur();
    fireEvent.keyDown(document.body, { key: "/" });
    expect(document.activeElement).toBe(filterField());
    const other = document.createElement("input");
    document.body.append(other);
    other.focus();
    fireEvent.keyDown(other, { key: "/" });
    expect(document.activeElement).toBe(other);
    other.remove();
  });
});

describe("CancelledTasks", () => {
  const summary = (id: string, title: string, minutes: number) =>
    ({ id, title, finished_at: ago(minutes), updated_at: ago(minutes) }) as TaskSummary;

  it("lists cancelled tasks newest first behind Cancelled (n), each linking to its task", () => {
    render(
      <CancelledTasks
        tasks={[summary("B-3", "Old idea", 60 * 30), summary("B-18", "Wrong turn", 90)]}
        area="build"
        limit={50}
        now={FIXTURE_NOW}
      />,
    );
    expect(screen.getByText("Cancelled (2)")).toBeTruthy();
    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/build/B-18", "/build/B-3"]);
    expect(screen.getByText("cancelled 1 h ago")).toBeTruthy();
  });

  it("shows nothing without cancelled tasks", () => {
    const { container } = render(
      <CancelledTasks tasks={[]} area="build" limit={50} now={FIXTURE_NOW} />,
    );
    expect(container.textContent).toBe("");
  });
});

describe("board fixtures", () => {
  it.each([
    ["build", BUILD_BOARD_FIXTURE],
    ["refine", REFINE_BOARD_FIXTURE],
    ["review", REVIEW_BOARD_FIXTURE],
    ["maintain", MAINTAIN_BOARD_FIXTURE],
    ["improve", IMPROVE_BOARD_FIXTURE],
    ["empty", EMPTY_BUILD_BOARD_FIXTURE],
  ])("%s parses with boardSchema", (_name, board) => {
    expect(boardSchema.parse(board)).toEqual(board);
  });
});

describe("AreaBoard", () => {
  it("links only working agents in the filtered columns, including reviewers", () => {
    render(<AreaBoard board={BUILD_BOARD_FIXTURE} now={FIXTURE_NOW} />);
    const nav = screen.getByRole("navigation", { name: "Working now" });
    expect(
      within(nav)
        .getByRole("link", { name: /B-17.*Activity/ })
        .getAttribute("href"),
    ).toBe("/build/B-17?tab=activity");
    expect(
      within(nav)
        .getByRole("link", { name: /B-12.*Agents/ })
        .getAttribute("href"),
    ).toBe("/agents?run=run-12&project=aletha");
    expect(within(nav).getByText(CARD_FIXTURES.findings.title)).toBeTruthy();
    const reviewer = within(column("Reviewing")).getByRole("link", {
      name: /Working.*Reviewer on Pi.*Open in Agents/,
    });
    expect(reviewer.getAttribute("href")).toBe("/agents?run=run-12&project=aletha");
    fireEvent.change(filterField(), { target: { value: "working reviewer" } });
    expect(within(nav).getAllByRole("link")).toHaveLength(1);
    expect(idsIn("Reviewing")).toEqual(["B-12"]);
    fireEvent.change(filterField(), { target: { value: "blocked" } });
    expect(screen.queryByRole("navigation", { name: "Working now" })).toBeNull();
    expect(idsIn("Building")).toEqual(["B-19"]);
  });

  it("offers the task instead of a missing Activity tab, without losing managed run links", () => {
    const board = {
      ...BUILD_BOARD_FIXTURE,
      columns: BUILD_BOARD_FIXTURE.columns.map((column) => ({
        ...column,
        cards: column.cards.map((card) => ({ ...card, hasActivityTab: false })),
      })),
    };
    render(<AreaBoard board={board} now={FIXTURE_NOW} />);
    const nav = within(screen.getByRole("navigation", { name: "Working now" }));
    expect(nav.getByRole("link", { name: /B-17.*Task/ }).getAttribute("href")).toBe("/build/B-17");
    const session = within(column("Building")).getByRole("link", { name: /Working.*Open task/ });
    expect(session.getAttribute("href")).toBe("/build/B-17");
    expect(screen.queryByText(/View activity/)).toBeNull();
    expect(nav.getByRole("link", { name: /B-12.*Agents/ }).getAttribute("href")).toBe(
      "/agents?run=run-12&project=aletha",
    );
  });

  it.each(["starting", "pausing"] as const)(
    "does not count a %s run or a session without a turn as working",
    (phase) => {
      const board = {
        ...BUILD_BOARD_FIXTURE,
        columns: BUILD_BOARD_FIXTURE.columns.map((column) => ({
          ...column,
          cards: column.cards.map((card) => {
            if (card.agent?.run) {
              return { ...card, agent: { ...card.agent, run: { ...card.agent.run, phase } } };
            }
            return card.agent?.state === "working" ? { ...card, agent: null } : card;
          }),
        })),
      };
      render(<AreaBoard board={board} now={FIXTURE_NOW} />);
      expect(screen.queryByRole("navigation", { name: "Working now" })).toBeNull();
      expect(screen.getByText("Session attached")).toBeTruthy();
      fireEvent.change(filterField(), {
        target: { value: phase === "pausing" ? "handover reviewer" : "starting" },
      });
      expect(idsIn("Reviewing")).toEqual(["B-12"]);
    },
  );

  it("renders title, summary, Needs you and one labelled column per stage", () => {
    render(<AreaBoard board={BUILD_BOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Build");
    expect(screen.getByText("3 need you")).toBeTruthy();
    expect(screen.getByText("12 merged in 7 days")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Needs you" })).toBeTruthy();
    for (const title of ["Ready", "Building", "Validating", "Reviewing", "PR", "Merged"]) {
      expect(column(title)).toBeTruthy();
    }
    expect(within(column("Building")).getAllByRole("listitem")).toHaveLength(4);
  });

  it("shows 8 terminal rows until Show all", () => {
    render(<AreaBoard board={BUILD_BOARD_FIXTURE} now={FIXTURE_NOW} />);
    const merged = column("Merged");
    expect(within(merged).getAllByRole("listitem")).toHaveLength(8);
    fireEvent.click(within(merged).getByRole("button", { name: "Show all" }));
    expect(within(merged).getAllByRole("listitem")).toHaveLength(23);
    expect(within(merged).queryByRole("button", { name: "Show all" })).toBeNull();
  });

  it("says Nothing needs you when empty and shows the empty column sentences", () => {
    render(<AreaBoard board={EMPTY_BUILD_BOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(screen.getByRole("heading", { name: "Needs you" })).toBeTruthy();
    expect(screen.getByText("Nothing needs you.")).toBeTruthy();
    expect(
      within(column("Ready")).getByText(
        "Ready is empty. Create a build task with New task or approve a spec in Refine.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("0 need you")).toBeTruthy();
  });

  it("gives a column of any process an empty sentence from its place", () => {
    const stages = [
      { id: "triage", title: "Triage", card: "ticket", driver: "human", terminal: false },
      { id: "work", title: "Work", card: "working", driver: "agent", terminal: false },
      { id: "check", title: "Check", card: "gates", driver: "system", terminal: false },
      { id: "hand", title: "Hand-off", card: "pr", driver: "agent", terminal: false },
      { id: "done", title: "Done", card: "done", driver: null, terminal: true },
    ] as const;
    const text = (index: number) => emptyColumnText("acme/flow", stages, index);
    expect(text(0)).toBe("Triage is empty. Create a task with New task.");
    expect(text(1)).toBe("Work is empty. Start a task from Triage.");
    expect(text(2)).toBe("Check is empty. The gate runs when an agent advances a task.");
    expect(text(3)).toBe("Hand-off is empty. A task moves here from Check.");
    expect(text(4)).toBe("Done is empty. A task lands here when it is finished.");
  });

  it("offers the process control only when the area has several processes", () => {
    const onProcessChange = vi.fn<(ref: string) => void>();
    render(
      <AreaBoard
        board={MAINTAIN_BOARD_FIXTURE}
        now={FIXTURE_NOW}
        onProcessChange={onProcessChange}
      />,
    );
    const control = screen.getByRole("group", { name: "Process" });
    expect(
      within(control).getByRole("button", { name: "Maintain" }).getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(within(control).getByRole("button", { name: "Improve" }));
    expect(onProcessChange).toHaveBeenCalledWith("core/improve");
    cleanup();
    render(<AreaBoard board={REFINE_BOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(screen.queryByRole("group", { name: "Process" })).toBeNull();
  });

  it("names the project on cards only for All projects", () => {
    render(<AreaBoard board={REVIEW_BOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(within(column("Inbox")).queryByText("aletha")).toBeNull();
    cleanup();
    render(<AreaBoard board={REFINE_BOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(within(column("Inbox")).getByText("fctry")).toBeTruthy();
  });

  it("renders an unknown plugin card with the generic card and fills the launch slot", () => {
    render(
      <AreaBoard
        board={IMPROVE_BOARD_FIXTURE}
        now={FIXTURE_NOW}
        launch={(card) => <span>launch {card.id}</span>}
      />,
    );
    const proposed = column("Proposed");
    expect(within(proposed).getByRole("link", { name: "Advisory for lodash" })).toBeTruthy();
    expect(within(proposed).getByText("launch I-2")).toBeTruthy();
  });
});
