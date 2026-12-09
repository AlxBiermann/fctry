import { cleanup, render, screen, within } from "@testing-library/react";
import { CHECK_STATUSES } from "@fctry/core";
import { afterEach, describe, expect, it } from "vitest";
import { lampStateOf } from "./Lamp.tsx";
import { LampBoard, type LampCheck } from "./LampBoard.tsx";

const CHECKS: LampCheck[] = [
  { id: "typecheck", state: "ok" },
  { id: "lint", state: "fail" },
  { id: "docs", state: "skip" },
  { id: "test", state: "run" },
  { id: "proofs", state: "wait" },
];

function lamps(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-s][title]"));
}

afterEach(cleanup);

describe("LampBoard", () => {
  it("lights one lamp per check with its state, its id and a text alternative", () => {
    const { container } = render(<LampBoard checks={CHECKS} green={false} />);
    const found = lamps(container);
    expect(found.map((lamp) => lamp.dataset.s)).toEqual(["ok", "fail", "skip", "run", "wait"]);
    expect(found.map((lamp) => lamp.title)).toEqual([
      "typecheck: passed",
      "lint: failed",
      "docs: skipped",
      "test: running",
      "proofs: waiting",
    ]);
    for (const lamp of found) expect(lamp.textContent).toBe(lamp.title);
    const items = within(screen.getByRole("list", { name: "Gate checks" })).getAllByRole(
      "listitem",
    );
    expect(items.map((item) => item.dataset.s)).toEqual(["ok", "fail", "skip", "run", "wait"]);
    expect(items[1]?.textContent).toContain("lint");
  });

  it("turns ok lamps green only when the whole gate is green", () => {
    const red = render(<LampBoard checks={CHECKS} green={false} />);
    expect(lamps(red.container).filter((lamp) => lamp.hasAttribute("data-green"))).toEqual([]);
    red.unmount();

    const { container } = render(<LampBoard checks={CHECKS} green />);
    const green = lamps(container).filter((lamp) => lamp.hasAttribute("data-green"));
    expect(green.map((lamp) => lamp.title)).toEqual(["typecheck: passed"]);
  });

  it("renders the compact strip without visible ids but with the same alternatives", () => {
    const { container } = render(
      <LampBoard variant="strip" checks={CHECKS} green label="Gate of B-14" />,
    );
    const list = screen.getByRole("list", { name: "Gate of B-14" });
    expect(list.querySelectorAll(".mono")).toHaveLength(0);
    expect(lamps(container).map((lamp) => lamp.title)).toEqual([
      "typecheck: passed",
      "lint: failed",
      "docs: skipped",
      "test: running",
      "proofs: waiting",
    ]);
  });

  it("maps gate check statuses to lamp states", () => {
    expect(CHECK_STATUSES.map(lampStateOf)).toEqual(["ok", "fail", "skip", "run", "wait"]);
  });
});
