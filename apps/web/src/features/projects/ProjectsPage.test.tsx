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
      onUpdate={() => undefined}
      onRemove={() => undefined}
      defaults={defaults}
      defaultReviewRounds={2}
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

  it("shows a local gate without suggesting a repository file", () => {
    renderPage({
      gateConfigs: {
        aletha: {
          scope: "user",
          path: null,
          exists: true,
          problems: [],
          config: { schema: 1, budgetSeconds: 30, checks: [{ id: "local", run: "make check" }] },
        },
      },
    });
    openRow("aletha");
    expect(screen.getByText("Local project settings")).toBeTruthy();
    expect(screen.getByText("make check")).toBeTruthy();
    expect(screen.queryByText(NO_GATE_FILE)).toBeNull();
  });

  it("names the gate file relative to the repository only when it lies inside it", () => {
    expect(gateFileLabel("/r/aletha/.fctry/gate.json", "/r/aletha")).toBe(".fctry/gate.json");
    expect(gateFileLabel("/r/aletha/.fctry/gate.json", "/r/aletha/")).toBe(".fctry/gate.json");
    expect(gateFileLabel("/r/aletha-2/.fctry/gate.json", "/r/aletha")).toBe(
      "/r/aletha-2/.fctry/gate.json",
    );
  });

  it("can pin the current default to a project and return to inheritance", () => {
    const onSettingsChange = vi.fn();
    renderPage({ defaultReviewRounds: 4, onSettingsChange });
    openRow("aletha");
    const input = screen.getByRole("spinbutton", { name: "Maximum review rounds" });
    expect(input.getAttribute("placeholder")).toBe("4");
    fireEvent.change(input, { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Save review rounds" }));
    expect(onSettingsChange).toHaveBeenCalledWith("aletha", { reviewRounds: 4 });
    cleanup();

    renderPage({
      projects: projectsFixture.map((project) => ({
        ...project,
        settings: { ...project.settings, reviewRounds: 4 },
      })),
      onSettingsChange,
    });
    openRow("aletha");
    fireEvent.click(screen.getByRole("button", { name: "Use global default (2)" }));
    expect(onSettingsChange).toHaveBeenLastCalledWith("aletha", { reviewRounds: null });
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
    expect(screen.getByText("Type the absolute path of a git repository.")).toBeTruthy();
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

  it("refuses a relative path before sending it, and drops the field prefix of a refusal", async () => {
    const onAdd = vi.fn(() => Promise.reject(new Error("path: /tmp/x is not a directory")));
    renderPage({ projects: [], gateConfigs: {}, onAdd });
    const path = screen.getByLabelText("Path");
    for (const relative of ["relative/path", "./repo", "~/src/app"]) {
      fireEvent.change(path, { target: { value: relative } });
      fireEvent.click(screen.getByRole("button", { name: "Add project" }));
      expect(screen.getByText("Enter an absolute path, such as /Users/you/src/app.")).toBeTruthy();
    }
    expect(onAdd).not.toHaveBeenCalled();
    fireEvent.change(path, { target: { value: "/tmp/x" } });
    fireEvent.click(screen.getByRole("button", { name: "Add project" }));
    expect(onAdd).toHaveBeenCalledWith({ path: "/tmp/x" });
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe("/tmp/x is not a directory");
    });
  });

  it("renames a project and changes its default branch with one patch", () => {
    const onUpdate = vi.fn();
    renderPage({ projects: projectsFixture.slice(2), onUpdate });
    openRow("Field notes");
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save name and branch" });
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: " Notes " } });
    fireEvent.change(screen.getByLabelText("Default branch"), { target: { value: "main" } });
    fireEvent.click(save);
    expect(onUpdate).toHaveBeenCalledWith("notes", { name: "Notes", defaultBranch: "main" });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: " " } });
    expect(save.disabled).toBe(true);
  });

  it("removes a project only after a confirmation that keeps the repository", async () => {
    const onRemove = vi.fn();
    renderPage({ projects: projectsFixture.slice(2), onRemove });
    openRow("Field notes");
    fireEvent.click(screen.getByRole("button", { name: "Remove project Field notes" }));
    const dialog = screen.getByRole("dialog", { name: "Remove Field notes?" });
    expect(dialog.textContent).toContain("/Users/you/Develop/notes");
    expect(dialog.textContent).toContain("are not touched");
    expect(onRemove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove project" }));
    expect(onRemove).toHaveBeenCalledWith("notes");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("says a project with open tasks cannot be removed, and shows the refusal in the dialog", async () => {
    const onRemove = vi.fn(() =>
      Promise.reject(new Error("Project has 8 open tasks. Cancel them first.")),
    );
    renderPage({ projects: projectsFixture.slice(0, 1), onRemove });
    openRow("aletha");
    expect(screen.getByText(/8 tasks are still open/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove project aletha" }));
    const dialog = screen.getByRole("dialog", { name: "Remove aletha?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove project" }));
    await waitFor(() => {
      expect(within(dialog).getByRole("alert").textContent).toBe(
        "Project has 8 open tasks. Cancel them first.",
      );
    });
  });
});
