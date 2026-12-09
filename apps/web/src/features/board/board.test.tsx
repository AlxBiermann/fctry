import { boardSchema } from "@fctry/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_NOW } from "../cards/fixtures.ts";
import { AreaBoard } from "./AreaBoard.tsx";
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

  it("shows 20 terminal rows until Show all", () => {
    render(<AreaBoard board={BUILD_BOARD_FIXTURE} now={FIXTURE_NOW} />);
    const merged = column("Merged");
    expect(within(merged).getAllByRole("listitem")).toHaveLength(20);
    fireEvent.click(within(merged).getByRole("button", { name: "Show all" }));
    expect(within(merged).getAllByRole("listitem")).toHaveLength(23);
    expect(within(merged).queryByRole("button", { name: "Show all" })).toBeNull();
  });

  it("hides Needs you when empty and shows the empty column sentences", () => {
    render(<AreaBoard board={EMPTY_BUILD_BOARD_FIXTURE} now={FIXTURE_NOW} />);
    expect(screen.queryByRole("heading", { name: "Needs you" })).toBeNull();
    expect(
      within(column("Ready")).getByText(
        'Ready is empty. Create a build task with "fctry task create --kind build" or approve a spec in Refine.',
      ),
    ).toBeTruthy();
    expect(screen.getByText("0 need you")).toBeTruthy();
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
