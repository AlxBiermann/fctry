import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { VerdictBar } from "./VerdictBar.tsx";

function sweeping(container: HTMLElement): boolean {
  return container.querySelector("[data-sweep]") !== null;
}

afterEach(cleanup);

describe("VerdictBar", () => {
  it("does not sweep on first render", () => {
    const { container } = render(<VerdictBar fill="hold">gate: RED (lint)</VerdictBar>);
    expect(sweeping(container)).toBe(false);
  });

  it("sweeps when the text changes under the same fill", () => {
    const { container, rerender } = render(<VerdictBar fill="hold">gate: RED (lint)</VerdictBar>);
    rerender(<VerdictBar fill="hold">gate: RED (lint)</VerdictBar>);
    expect(sweeping(container)).toBe(false);
    rerender(<VerdictBar fill="hold">gate: RED (lint, proofs)</VerdictBar>);
    expect(sweeping(container)).toBe(true);
  });

  it("restarts the sweep on every change of fill or explicit verdict", () => {
    const { container, rerender } = render(
      <VerdictBar fill="hold" verdict="a">
        <b>x</b>
      </VerdictBar>,
    );
    const first = () => container.querySelector("[aria-hidden]");
    const before = first();
    rerender(
      <VerdictBar fill="go" verdict="a">
        <b>x</b>
      </VerdictBar>,
    );
    const afterFill = first();
    expect(sweeping(container)).toBe(true);
    expect(afterFill).not.toBe(before);
    rerender(
      <VerdictBar fill="go" verdict="b">
        <b>x</b>
      </VerdictBar>,
    );
    expect(first()).not.toBe(afterFill);
  });
});
