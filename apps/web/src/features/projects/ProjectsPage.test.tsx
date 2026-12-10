import { gateConfigSchema, gateConfigViewSchema, projectSummarySchema } from "@fctry/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gateConfigsFixture, projectsFixture } from "./fixtures.ts";
import type { ProjectsPageProps } from "./ProjectsPage.tsx";
import { EXAMPLE_GATE_FILE, gateFileLabel, NO_GATE_FILE, ProjectsPage } from "./ProjectsPage.tsx";

afterEach(cleanup);

const defaults = {
  harness: "claude",
  worktrees: true,
  autoLaunch: { reviewer: true, worker: false },
};

function renderPage(props: Partial<ProjectsPageProps> = {}) {
  return render(
    <ProjectsPage
      projects={projectsFixture}
      gateConfigs={gateConfigsFixture}
      onAdd={() => undefined}
      onSettingsChange={() => undefined}
      onHarnessChange={() => undefined}
      defaults={defaults}
      onDefaultsChange={() => undefined}
      {...props}
    />,
  );
}

function openRow(name: string) {
  fireEvent.click(screen.getByRole("button", { name: `Show options of ${name}` }));
}

describe("ProjectsPage", () => {
  it("the fixtures and the example gate file parse with the core schemas", () => {
    for (const project of projectsFixture) projectSummarySchema.parse(project);
    for (const view of Object.values(gateConfigsFixture)) gateConfigViewSchema.parse(view);
    expect(() => gateConfigSchema.parse(JSON.parse(EXAMPLE_GATE_FILE))).not.toThrow();
  });

  it("hides a project's options until its row is opened", () => {
    renderPage();
    expect(screen.getByText("2 need you")).toBeTruthy();
    expect(screen.getByText("1 needs you")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Settings of aletha" })).toBeNull();
    expect(screen.queryByText("pnpm lint --fix")).toBeNull();

    const toggle = screen.getByRole("button", { name: "Show options of aletha" });
    const panel = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe("Hide options");
    expect(panel?.hidden).toBe(false);
    const settings = screen.getByRole("group", { name: "Settings of aletha" });
    expect(panel?.contains(settings)).toBe(true);
    expect(
      within(settings).getByLabelText<HTMLInputElement>(
        "Launch a reviewer when a task enters review",
      ).checked,
    ).toBe(true);
    expect(screen.getByText("pnpm lint --fix")).toBeTruthy();
    expect(screen.queryByText(NO_GATE_FILE)).toBeNull();
  });

  it("shows the missing gate file sentence with the example only for that project", () => {
    renderPage();
    for (const project of projectsFixture) openRow(project.name);
    expect(screen.getAllByText(NO_GATE_FILE)).toHaveLength(1);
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

  it("sends a settings patch from a project's checkbox", () => {
    const onSettingsChange = vi.fn();
    renderPage({ projects: projectsFixture.slice(0, 1), onSettingsChange });
    openRow("aletha");
    fireEvent.click(
      within(screen.getByRole("group", { name: "Settings of aletha" })).getByLabelText(
        "Launch a worker when a task returns to an agent stage",
      ),
    );
    expect(onSettingsChange).toHaveBeenCalledWith("aletha", { autoLaunch: { worker: true } });
  });

  it("saves a project's harness as typed, and the default harness of new projects", async () => {
    const onHarnessChange = vi.fn(() => Promise.reject(new Error("invalid_input: harness: bad")));
    const onDefaultsChange = vi.fn();
    renderPage({ projects: projectsFixture.slice(0, 1), onHarnessChange, onDefaultsChange });
    openRow("aletha");
    const [project, fallback] = screen.getAllByLabelText<HTMLInputElement>("Harness");
    const [saveProject, saveDefault] = screen.getAllByRole<HTMLButtonElement>("button", {
      name: "Save harness",
    });
    if (!project || !fallback || !saveProject || !saveDefault) throw new Error("fields missing");
    expect(saveProject.disabled).toBe(true);
    fireEvent.change(project, { target: { value: " codex --model o3 " } });
    fireEvent.click(saveProject);
    expect(onHarnessChange).toHaveBeenCalledWith("aletha", "codex --model o3");
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe("invalid_input: harness: bad");
    });

    expect(fallback.value).toBe("claude");
    fireEvent.change(fallback, { target: { value: "omp" } });
    fireEvent.click(saveDefault);
    expect(onDefaultsChange).toHaveBeenCalledWith({ harness: "omp" });
  });

  it("sends a patch for the one default that changed and shows a refusal", async () => {
    const onDefaultsChange = vi.fn(() => Promise.reject(new Error("invalid_input: nope")));
    renderPage({ onDefaultsChange });
    const group = screen.getByRole("group", { name: "Default project settings" });
    fireEvent.click(within(group).getByLabelText("Create a worktree per task"));
    expect(onDefaultsChange).toHaveBeenCalledWith({ worktrees: false });
    await waitFor(() => {
      expect(within(group).getByRole("alert").textContent).toBe("invalid_input: nope");
    });
  });

  it("opens the add form on an empty list and reports a refused path", async () => {
    const onAdd = vi.fn(() =>
      Promise.reject(new Error("conflict: /tmp/x is not a git repository")),
    );
    renderPage({ projects: [], gateConfigs: {}, onAdd });
    expect(screen.getByText("No project yet. Add a git repository by its path.")).toBeTruthy();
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
