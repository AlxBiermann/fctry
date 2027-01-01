import { parseSpec, type CommandInput } from "@fctry/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BUILD_BOARD_FIXTURE,
  MAINTAIN_BOARD_FIXTURE,
  REVIEW_BOARD_FIXTURE,
} from "../features/board/fixtures.ts";
import {
  agentsFixture,
  agentsProjectFixture,
  noHerdrSettingsFixture,
  settingsFixture,
} from "../features/settings/fixtures.ts";
import { NewTaskDialog, type NewTaskDialogProps } from "./NewTask.tsx";

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

const VALID =
  "## Goal\nRetry\n## Scope\nclient\n## Proof criteria\n- **P1** Retry: `pnpm test` exits 0\n";
const PROJECTS = [
  { id: "aletha", name: "Aletha" },
  { id: "demo", name: "Demo" },
] as const;

function show(props: Partial<NewTaskDialogProps> = {}, settings = noHerdrSettingsFixture) {
  const calls: CommandInput<"task.create">[] = [];
  const onClose = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(["settings.get", {}], settings);
  for (const { id } of PROJECTS) {
    const view = id === "aletha" ? agentsProjectFixture : agentsFixture;
    client.setQueryData(["settings.agents", { project: id }], {
      ...view,
      processes: view.processes.map((entry) => ({
        ...entry,
        stages: entry.stages.map((stage, index) =>
          index === 0 ? { ...stage, title: `${id} entrance` } : stage,
        ),
      })),
    });
  }
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    expect(url).toBe("/api/rpc/task.create");
    const input = JSON.parse(init.body as string) as CommandInput<"task.create">;
    calls.push(input);
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true, result: { id: "T-1", existed: false } })),
    );
  });
  render(
    <QueryClientProvider client={client}>
      <NewTaskDialog projects={PROJECTS} project={undefined} onClose={onClose} {...props} />
    </QueryClientProvider>,
  );
  return { calls, onClose };
}

function enter(field: string, value: string) {
  fireEvent.change(screen.getByLabelText(field), { target: { value } });
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

async function createAndOpen(href: string) {
  click("Create task");
  await waitFor(() => {
    expect(navigate).toHaveBeenCalledWith({ href });
  });
}

afterEach(() => {
  cleanup();
  navigate.mockClear();
  vi.unstubAllGlobals();
});

describe("New task", () => {
  it("starts on an idea, requires a project and a title and keeps the selected project's stages", async () => {
    const { calls, onClose } = show();
    expect(screen.getByRole("button", { name: "Plan an idea" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    click("Create task");
    expect(screen.getByText("Choose a project.")).toBeTruthy();
    expect(screen.getByText("Give the task a title.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Project"));
    expect(calls).toEqual([]);
    enter("Project", "aletha");
    click("Create task");
    expect(document.activeElement).toBe(screen.getByLabelText("Title"));
    expect(screen.getByRole("list", { name: "Stages" }).textContent).toContain("aletha entrance");
    enter("Project", "demo");
    expect(screen.getByRole("list", { name: "Stages" }).textContent).toContain("demo entrance");
    enter("Title", "  Clarify scope  ");
    expect(screen.getByText(/copy a prompt into your own agent/)).toBeTruthy();
    await createAndOpen("/refine/T-1?project=demo");
    expect(onClose).toHaveBeenCalledOnce();
    expect(calls).toEqual([
      {
        project: "demo",
        process: "core/refine",
        title: "Clarify scope",
        ticket: { source: "manual", title: "Clarify scope", body: "" },
      },
    ]);
  });

  it("keeps the ticket across choices, sends batch mode only on request, and never turns the ticket into a spec", async () => {
    const { calls } = show({ project: "aletha", board: BUILD_BOARD_FIXTURE });
    expect(screen.queryByLabelText("Project")).toBeNull();
    enter("Title", "Retry");
    enter("Ticket", VALID);
    enter("Spec", "A different draft");
    click("Plan an idea");
    expect(screen.getByText(/will discard that draft/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Ask independent questions together"));
    click("Fix a bug");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByLabelText("Spec")).toBeNull();
    click("Build from a spec");
    expect(screen.getByDisplayValue("A different draft")).toBeTruthy();
    click("Plan an idea");
    expect(screen.getByRole<HTMLInputElement>("checkbox").checked).toBe(true);
    await createAndOpen("/refine/T-1?project=aletha");
    expect(calls).toEqual([
      {
        project: "aletha",
        process: "core/refine",
        title: "Retry",
        ticket: { source: "manual", title: "Retry", body: VALID.trim() },
        input: { interview: "batch" },
      },
    ]);
  });

  it("opens Fix in the Build area without sending the spec or a previous interview choice", async () => {
    const { calls } = show({ projects: [PROJECTS[0]] });
    fireEvent.click(screen.getByRole("checkbox"));
    enter("Title", "Retry");
    click("Build from a spec");
    enter("Spec", VALID);
    click("Fix a bug");
    expect(screen.getByText(/reproduces the bug/)).toBeTruthy();
    await createAndOpen("/build/T-1?project=aletha");
    expect(calls).toEqual([
      {
        project: "aletha",
        process: "core/fix",
        title: "Retry",
        ticket: { source: "manual", title: "Retry", body: "" },
      },
    ]);
  });

  it("writes a spec from fields and preserves the exact draft when switching processes or editors", async () => {
    const { calls } = show({ projects: [PROJECTS[1]] });
    expect(screen.queryByLabelText("Project")).toBeNull();
    expect(screen.getByText("For Demo. Only a title is required.")).toBeTruthy();
    click("Build from a spec");
    enter("Title", "Retry");
    click("Write with fields");
    enter("Goal", "Recover from timeouts");
    enter("Scope", "Only `src/retry/**`");
    enter("Evidence for P1", "screenshot");
    enter("Expected result for P1", "Show a retry button");
    click("Add proof criterion");
    enter("Evidence for P2", "command");
    enter("Expected result for P2", "Tests pass");
    enter("Command for P2", "pnpm test");
    click("Fix a bug");
    expect(screen.queryByLabelText("Goal")).toBeNull();
    click("Build from a spec");
    expect(screen.getByDisplayValue("pnpm test")).toBeTruthy();
    click("Edit Markdown");
    const text = screen.getByLabelText<HTMLTextAreaElement>("Spec").value;
    expect(parseSpec(text)).toMatchObject({
      ok: true,
      spec: {
        goal: "Recover from timeouts",
        scopeGlobs: ["src/retry/**"],
        criteria: [
          { id: "P1", kind: "screenshot", claim: "Show a retry button" },
          { id: "P2", kind: "command", command: "pnpm test", expectExit: 0 },
        ],
      },
    });
    click("Write with fields");
    await createAndOpen("/build/T-1?project=demo");
    expect(calls[0]?.spec).toBe(text);
  });

  it("keeps an explicit command out of a draft until the user chooses command evidence", async () => {
    const { calls } = show({ project: "demo" });
    click("Build from a spec");
    enter("Title", "Retry");
    click("Write with fields");
    enter("Goal", "Recover from timeouts");
    enter("Expected result for P1", "Tests: `pnpm test` exits 0");
    expect(screen.getByText(/Choose the evidence for P1/)).toBeTruthy();
    await createAndOpen("/build/T-1?tab=spec&project=demo");
    expect(parseSpec(calls[0]?.spec ?? "").ok).toBe(false);
  });

  it("leaves handwritten content in Markdown even when the spec is otherwise valid", () => {
    show({ project: "demo" });
    click("Build from a spec");
    enter("Spec", VALID + "\n## Decisions\nKeep this note.\n");
    expect(screen.queryByRole("button", { name: "Write with fields" })).toBeNull();
    expect(screen.getByText("The spec format is valid.")).toBeTruthy();
  });

  it.each(["", "## Goal\nRetry"])(
    "saves an unfinished build (%s) and opens the Spec tab",
    async (spec) => {
      const { calls } = show({ project: "aletha" });
      click("Build from a spec");
      enter("Title", "Retry");
      enter("Spec", spec);
      expect(screen.getByText(/will wait in Ready/)).toBeTruthy();
      if (spec) expect(screen.getByText(/Missing section: ## Scope/)).toBeTruthy();
      expect(screen.queryByText(/launch is on/)).toBeNull();
      await createAndOpen("/build/T-1?tab=spec&project=aletha");
      expect(calls[0]?.spec).toBe(spec || undefined);
    },
  );

  it("checks syntax and distinguishes copy, possible automatic launch and manual start", async () => {
    const { calls } = show({ board: BUILD_BOARD_FIXTURE });
    enter("Project", "demo");
    enter("Title", "Retry");
    enter("Spec", VALID);
    expect(screen.getByText("The spec format is valid.")).toBeTruthy();
    expect(screen.getByText(/copy a prompt/)).toBeTruthy();
    enter("Project", "aletha");
    expect(screen.getByText(/Automatic launch is on/)).toBeTruthy();
    await createAndOpen("/build/T-1?project=aletha");
    expect(calls[0]?.spec).toBe(VALID);
    cleanup();
    show({ project: "aletha", board: BUILD_BOARD_FIXTURE }, settingsFixture);
    enter("Spec", VALID);
    expect(screen.getByText(/when you’re ready/)).toBeTruthy();
  });

  it("can keep a single Build in Ready without changing the project's automatic launch", async () => {
    const { calls } = show({ project: "aletha", board: BUILD_BOARD_FIXTURE });
    enter("Title", "Check with design first");
    enter("Spec", VALID);
    expect(screen.getByText(/Automatic launch is on/)).toBeTruthy();
    const manual = "Skip automatic start for this task";
    fireEvent.click(screen.getByRole("checkbox", { name: manual }));
    expect(screen.queryByText(/Automatic launch is on/)).toBeNull();
    expect(screen.getByText(/when you’re ready/)).toBeTruthy();
    click("Fix a bug");
    expect(screen.queryByRole("checkbox", { name: manual })).toBeNull();
    click("Build from a spec");
    await createAndOpen("/build/T-1?project=aletha");
    expect(calls[0]?.input).toEqual({ manualStart: true });
  });

  it("retains the selected plugin and gives its spec a separate draft", async () => {
    const custom = { ref: "example/docs", title: "Document" };
    const { calls } = show({
      project: "demo",
      board: {
        ...BUILD_BOARD_FIXTURE,
        process: custom.ref,
        processes: [...BUILD_BOARD_FIXTURE.processes, custom],
      },
    });
    expect(screen.getByRole("button", { name: "Document" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    enter("Title", "Update the docs");
    enter("Spec", "Plugin draft");
    click("Build from a spec");
    expect(screen.getByLabelText<HTMLTextAreaElement>("Spec").value).toBe("");
    enter("Spec", VALID);
    click("Document");
    expect(screen.getByDisplayValue("Plugin draft")).toBeTruthy();
    await createAndOpen("/build/T-1?project=demo");
    expect(calls[0]).toMatchObject({ process: custom.ref, spec: "Plugin draft" });
  });

  it.each([MAINTAIN_BOARD_FIXTURE, REVIEW_BOARD_FIXTURE])(
    "keeps $area processes on their board",
    async (board) => {
      const { calls } = show({ board, project: "aletha" });
      expect(screen.queryByRole("button", { name: "Plan an idea" })).toBeNull();
      expect(screen.queryByLabelText("Spec")).toBeNull();
      enter("Title", "Review PR");
      await createAndOpen(`/${board.area}/T-1?project=aletha`);
      expect(calls[0]?.process).toBe(board.process);
    },
  );
});
