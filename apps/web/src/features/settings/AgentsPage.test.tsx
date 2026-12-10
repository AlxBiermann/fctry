import { agentsViewSchema, type ProcessAgents } from "@fctry/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentsPage, type AgentsPageProps } from "./AgentsPage.tsx";
import { agentsFixture, agentsProjectFixture } from "./fixtures.ts";

afterEach(cleanup);

function renderPage(props: Partial<AgentsPageProps> = {}) {
  return render(<AgentsPage view={agentsFixture} onSave={() => undefined} {...props} />);
}

function stages(process: string) {
  return within(screen.getByRole("list", { name: `Stages of ${process}` }));
}

describe("AgentsPage", () => {
  it("the fixtures parse with the core schema", () => {
    agentsViewSchema.parse(agentsFixture);
    agentsViewSchema.parse(agentsProjectFixture);
  });

  it("saves the role harnesses and stage models of one process as its new entry", async () => {
    const onSave = vi.fn();
    const { rerender } = renderPage({ onSave });
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save Build" });
    expect(save.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Reviewer harness"), {
      target: { value: "" },
    });
    fireEvent.click(stages("Build").getByRole("button", { name: "Ask for a model in Building" }));
    fireEvent.change(screen.getByLabelText("Harness of Building, model 1"), {
      target: { value: " codex " },
    });
    fireEvent.change(screen.getByLabelText("Effort of Building, model 1"), {
      target: { value: "high" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove PR, model 2" }));
    expect(screen.getByText("Unsaved changes.")).toBeTruthy();
    fireEvent.click(save);

    expect(onSave).toHaveBeenCalledWith("core/build", {
      harness: { worker: "claude --model sonnet" },
      stages: {
        building: { codex: { effort: "high" } },
        pr: { claude: { model: "haiku", effort: "low" } },
      },
    });
    // The saved entry comes back from the daemon.
    const entry = onSave.mock.calls[0]?.[1] as ProcessAgents;
    rerender(
      <AgentsPage view={{ ...agentsFixture, defaults: { "core/build": entry } }} onSave={onSave} />,
    );
    await waitFor(() => {
      expect(screen.getByText("Saved.")).toBeTruthy();
    });
    expect(save.disabled).toBe(true);
  });

  it("follows a value changed elsewhere while not edited, and keeps an edited draft", () => {
    const { rerender } = renderPage();
    const worker = () => {
      const [build] = screen.getAllByLabelText<HTMLInputElement>("Worker harness");
      if (build === undefined) throw new Error("no Worker harness");
      return build;
    };
    const withWorker = (harness: string) => ({
      ...agentsFixture,
      defaults: {
        "core/build": {
          ...agentsFixture.defaults["core/build"],
          harness: { worker: harness },
        },
      },
    });
    rerender(<AgentsPage view={withWorker("codex")} onSave={() => undefined} />);
    expect(worker().value).toBe("codex");
    expect(screen.queryByText("Unsaved changes.")).toBeNull();

    fireEvent.change(worker(), { target: { value: "omp" } });
    rerender(<AgentsPage view={withWorker("claude")} onSave={() => undefined} />);
    expect(worker().value).toBe("omp");
    expect(screen.getByText("Unsaved changes.")).toBeTruthy();
    // Discarding goes back to the server's value, not to the one the page opened with.
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(worker().value).toBe("claude");
  });

  it("refuses a model without a harness or a value, and a harness with an open quote", () => {
    const onSave = vi.fn();
    renderPage({ onSave });
    fireEvent.click(screen.getByRole("button", { name: "Ask for a model in Building" }));
    fireEvent.change(screen.getByLabelText("Model of Building, model 1"), {
      target: { value: "opus" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Ask for a model in Reviewing" }));
    fireEvent.change(screen.getByLabelText("Harness of Reviewing, model 1"), {
      target: { value: "claude" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Build" }));
    expect(screen.getByRole("alert").textContent).toBe(
      "Building, model 1: name the harness it is for, such as claude.\nReviewing, model 1: give a model or an effort.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    const build = within(screen.getByRole("region", { name: "Build" }));
    fireEvent.change(build.getByLabelText("Worker harness"), {
      target: { value: 'claude "open' },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Build" }));
    expect(screen.getByRole("alert").textContent).toBe(
      "Worker harness: must be a program and its arguments; close every quote.",
    );
    expect(onSave).not.toHaveBeenCalled();
  });

  it("shows what a project takes from all projects and overrides a model from there", () => {
    const onSave = vi.fn();
    renderPage({ view: agentsProjectFixture, onSave });
    expect(screen.getByText(/Agents of aletha/)).toBeTruthy();
    const [worker, reviewer] = screen.getAllByLabelText<HTMLInputElement>(/harness$/);
    expect(worker?.value).toBe("");
    expect(reviewer?.value).toBe("codex -m gpt-5.5");
    expect(screen.getAllByText("claude --model sonnet")).toHaveLength(1);

    // codex is the project's own; claude still comes from all projects.
    const pr = stages("Build");
    expect(pr.getByLabelText<HTMLInputElement>("Model of PR, model 1").value).toBe("gpt-5.5-mini");
    fireEvent.click(pr.getByRole("button", { name: "Override claude for PR" }));
    expect(pr.queryByRole("button", { name: "Override claude for PR" })).toBeNull();
    fireEvent.change(pr.getByLabelText("Model of PR, model 2"), { target: { value: "sonnet" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Build" }));
    expect(onSave).toHaveBeenCalledWith("core/build", {
      harness: { reviewer: "codex -m gpt-5.5" },
      stages: {
        pr: { codex: { model: "gpt-5.5-mini" }, claude: { model: "sonnet", effort: "low" } },
      },
    });
  });

  it("removes a process's entry when every field is emptied, and shows a refusal", async () => {
    const onSave = vi.fn(() => Promise.reject(new Error("invalid_input: nope")));
    renderPage({ onSave });
    for (const field of screen.getAllByLabelText(/^(Worker|Reviewer) harness$/).slice(0, 2)) {
      fireEvent.change(field, { target: { value: "" } });
    }
    fireEvent.click(screen.getByRole("button", { name: "Remove PR, model 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove PR, model 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Save Build" }));
    expect(onSave).toHaveBeenCalledWith("core/build", null);
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe("invalid_input: nope");
    });
  });
});
