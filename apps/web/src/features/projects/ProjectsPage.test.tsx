import { gateConfigSchema, gateConfigViewSchema, projectSummarySchema } from "@fctry/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gateConfigsFixture, projectsFixture } from "./fixtures.ts";
import { EXAMPLE_GATE_FILE, gateFileLabel, NO_GATE_FILE, ProjectsPage } from "./ProjectsPage.tsx";

afterEach(cleanup);

describe("ProjectsPage", () => {
  it("the fixtures and the example gate file parse with the core schemas", () => {
    for (const project of projectsFixture) projectSummarySchema.parse(project);
    for (const view of Object.values(gateConfigsFixture)) gateConfigViewSchema.parse(view);
    expect(() => gateConfigSchema.parse(JSON.parse(EXAMPLE_GATE_FILE))).not.toThrow();
  });

  it("shows the missing gate file sentence with the example only for that project", () => {
    render(
      <ProjectsPage
        projects={projectsFixture}
        gateConfigs={gateConfigsFixture}
        onAdd={() => undefined}
        onSettingsChange={() => undefined}
      />,
    );
    expect(screen.getAllByText(NO_GATE_FILE)).toHaveLength(1);
    expect(screen.getByText("2 need you")).toBeTruthy();
    expect(screen.getByText("1 needs you")).toBeTruthy();
    expect(screen.getByText("pnpm lint --fix")).toBeTruthy();
    expect(screen.getByText(/budgetSeconds: must be a positive integer/)).toBeTruthy();
  });

  it("names the gate file relative to the repository only when it lies inside it", () => {
    expect(gateFileLabel("/r/aletha/.fctry/gate.json", "/r/aletha")).toBe(".fctry/gate.json");
    expect(gateFileLabel("/r/aletha/.fctry/gate.json", "/r/aletha/")).toBe(".fctry/gate.json");
    expect(gateFileLabel("/r/aletha-2/.fctry/gate.json", "/r/aletha")).toBe(
      "/r/aletha-2/.fctry/gate.json",
    );
  });

  it("sends a settings patch from a checkbox", () => {
    const onSettingsChange = vi.fn();
    render(
      <ProjectsPage
        projects={projectsFixture.slice(0, 1)}
        gateConfigs={gateConfigsFixture}
        onAdd={() => undefined}
        onSettingsChange={onSettingsChange}
      />,
    );
    fireEvent.click(screen.getByLabelText("Launch a worker when a task returns to an agent stage"));
    expect(onSettingsChange).toHaveBeenCalledWith("aletha", { autoLaunch: { worker: true } });
  });

  it("opens the add form on an empty list and reports a refused path", async () => {
    const onAdd = vi.fn(() =>
      Promise.reject(new Error("conflict: /tmp/x is not a git repository")),
    );
    render(
      <ProjectsPage
        projects={[]}
        gateConfigs={{}}
        onAdd={onAdd}
        onSettingsChange={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add project" }));
    expect(screen.getByText("Type the path of a git repository.")).toBeTruthy();
    expect(onAdd).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Path"), { target: { value: " /tmp/x " } });
    fireEvent.click(screen.getByRole("button", { name: "Add project" }));
    expect(onAdd).toHaveBeenCalledWith({ path: "/tmp/x" });
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe(
        "conflict: /tmp/x is not a git repository",
      );
    });
  });
});
