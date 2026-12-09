import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { applyTheme } from "./theme.ts";
import { ThemeToggle } from "./ThemeToggle.tsx";

function pressed(): string[] {
  return screen
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-pressed") === "true")
    .map((button) => button.textContent);
}

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.theme;
  localStorage.clear();
});

describe("ThemeToggle", () => {
  it("follows a theme change made elsewhere on the page", async () => {
    document.documentElement.dataset.theme = "paper";
    render(<ThemeToggle />);
    expect(pressed()).toEqual(["Paper"]);
    await act(async () => {
      applyTheme("ink");
      await Promise.resolve();
    });
    expect(pressed()).toEqual(["Ink"]);
  });

  it("applies and stores the chosen theme", async () => {
    document.documentElement.dataset.theme = "ink";
    render(<ThemeToggle />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Paper" }));
      await Promise.resolve();
    });
    expect(document.documentElement.dataset.theme).toBe("paper");
    expect(localStorage.getItem("fctry.theme")).toBe("paper");
    expect(pressed()).toEqual(["Paper"]);
  });
});
