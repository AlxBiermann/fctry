import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectSwitcher } from "./ProjectSwitcher.tsx";

afterEach(cleanup);

const projects = [
  { id: "north-web", name: "Customer portal" },
  { id: "south-web", name: "Customer portal" },
  { id: "warehouse", name: "Dispatch" },
];

function open() {
  fireEvent.click(screen.getByRole("button", { name: /^Project:/ }));
  return screen.getByRole("combobox", { name: "Search projects" });
}

describe("ProjectSwitcher", () => {
  it("finds a project beyond the first screen by name and ID, without switching while typing", () => {
    const onChange = vi.fn();
    const many = Array.from({ length: 150 }, (_, i) => ({
      id: `repo-${String(i)}`,
      name: `Repo ${String(i)}`,
    }));
    render(<ProjectSwitcher projects={[...many, ...projects]} value={null} onChange={onChange} />);
    const search = open();
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "  SOUTH  Portal  " } });
    expect(screen.getByRole("option").textContent).toContain("south-web");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("south-web");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("keeps the highlighted project on a refresh and does not commit an empty result or IME input", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ProjectSwitcher projects={projects} value="warehouse" onChange={onChange} />,
    );
    const search = open();
    const status = screen.getByRole("status");
    fireEvent.change(search, { target: { value: "missing" } });
    expect(status.textContent).toBe("No matching projects.");
    expect(search.hasAttribute("aria-activedescendant")).toBe(false);
    fireEvent.keyDown(search, { key: "Enter" });
    fireEvent.change(search, { target: { value: "portal" } });
    expect(status.textContent).toBe("");
    fireEvent.keyDown(search, { key: "Enter", isComposing: true });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: "ArrowUp" });
    const south = screen.getByRole("option", { name: /south-web/ });
    expect(search.getAttribute("aria-activedescendant")).toBe(south.id);
    rerender(
      <ProjectSwitcher projects={projects.toReversed()} value="warehouse" onChange={onChange} />,
    );
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("south-web");
  });

  it("chooses the pointed project with Enter, even when two names match", () => {
    const onChange = vi.fn();
    render(<ProjectSwitcher projects={projects} value={null} onChange={onChange} />);
    const search = open();
    fireEvent.change(search, { target: { value: "portal" } });
    const south = screen.getByRole("option", { name: /south-web/ });
    fireEvent.mouseMove(south);
    expect(search.getAttribute("aria-activedescendant")).toBe(south.id);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("south-web");
  });

  it("discards a search on blur and allows returning to All projects with a pointer", () => {
    const onChange = vi.fn();
    render(<ProjectSwitcher projects={projects} value="warehouse" onChange={onChange} />);
    const search = open();
    fireEvent.change(search, { target: { value: "portal" } });
    fireEvent.blur(search);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    open();
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("Dispatch");
    fireEvent.click(screen.getByRole("option", { name: "All projects" }));
    expect(onChange).toHaveBeenCalledWith(null);
  });
});
