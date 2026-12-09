import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Tabs } from "./Tabs.tsx";

const TABS = [
  { id: "ticket", label: "Ticket" },
  { id: "spec", label: "Spec" },
  { id: "gates", label: "Gates" },
];

function Harness({ initial = "ticket" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <Tabs tabs={TABS} value={value} onChange={setValue} label="Task">
      <p>panel {value}</p>
    </Tabs>
  );
}

function tab(name: string): HTMLElement {
  return screen.getByRole("tab", { name });
}

function expectSelected(name: string) {
  for (const { label } of TABS) {
    const element = tab(label);
    const selected = label === name;
    expect(element.getAttribute("aria-selected")).toBe(String(selected));
    expect(element.tabIndex).toBe(selected ? 0 : -1);
  }
  expect(document.activeElement).toBe(tab(name));
  const panel = screen.getByRole("tabpanel");
  expect(panel.getAttribute("aria-labelledby")).toBe(tab(name).id);
  expect(tab(name).getAttribute("aria-controls")).toBe(panel.id);
  expect(panel.textContent).toBe(`panel ${name.toLowerCase()}`);
}

afterEach(cleanup);

describe("Tabs", () => {
  it("puts only the selected tab in the tab order", () => {
    render(<Harness initial="spec" />);
    expect(screen.getByRole("tablist").getAttribute("aria-label")).toBe("Task");
    expect(tab("Spec").tabIndex).toBe(0);
    expect(tab("Ticket").tabIndex).toBe(-1);
    expect(tab("Gates").tabIndex).toBe(-1);
    expect(tab("Ticket").hasAttribute("aria-controls")).toBe(false);
  });

  it("moves selection and focus with the arrow keys and wraps at both ends", () => {
    render(<Harness />);
    tab("Ticket").focus();
    fireEvent.keyDown(tab("Ticket"), { key: "ArrowRight" });
    expectSelected("Spec");
    fireEvent.keyDown(tab("Spec"), { key: "ArrowRight" });
    expectSelected("Gates");
    fireEvent.keyDown(tab("Gates"), { key: "ArrowRight" });
    expectSelected("Ticket");
    fireEvent.keyDown(tab("Ticket"), { key: "ArrowLeft" });
    expectSelected("Gates");
    fireEvent.keyDown(tab("Gates"), { key: "ArrowLeft" });
    expectSelected("Spec");
  });

  it("jumps to the first and last tab with Home and End", () => {
    render(<Harness initial="spec" />);
    fireEvent.keyDown(tab("Spec"), { key: "End" });
    expectSelected("Gates");
    fireEvent.keyDown(tab("Gates"), { key: "Home" });
    expectSelected("Ticket");
  });

  it("ignores other keys and selects on click", () => {
    render(<Harness />);
    fireEvent.keyDown(tab("Ticket"), { key: "ArrowDown" });
    expect(tab("Ticket").getAttribute("aria-selected")).toBe("true");
    fireEvent.click(tab("Gates"));
    expect(tab("Gates").getAttribute("aria-selected")).toBe("true");
    expect(tab("Ticket").getAttribute("aria-selected")).toBe("false");
  });
});
