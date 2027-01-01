import {
  MAX_AGENT_GUIDANCE,
  agentsViewSchema,
  type AgentRuntimeInfo,
  type ProcessAgents,
} from "@fctry/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentsPage, type AgentsPageProps } from "./AgentsPage.tsx";
import { agentsFixture, agentsProjectFixture, settingsFixture } from "./fixtures.ts";
import { T3Connection } from "./T3Connection.tsx";

afterEach(cleanup);

function renderPage(props: Partial<AgentsPageProps> = {}) {
  return render(<AgentsPage view={agentsFixture} onSave={() => undefined} {...props} />);
}

function stages(process: string) {
  return within(screen.getByRole("list", { name: `Stages of ${process}` }));
}

/** Unfolds a process to its editor, as `Edit` in its summary does. */
function edit(process: string) {
  fireEvent.click(screen.getByRole("button", { name: `Edit ${process}` }));
}

/** A row in the summary of a folded process. */
function summaryOf(process: string, title: "Worker" | "Reviewer" | "Preferences") {
  const region = within(screen.getByRole("region", { name: process }));
  const dd = region.getByText(title, { selector: "dt" }).nextElementSibling;
  if (!(dd instanceof HTMLElement)) throw new Error(`no summary of ${title} in ${process}`);
  return within(dd);
}

/** The hint a field's control is described by. */
function hintOf(control: HTMLElement): string | null | undefined {
  const id = control.getAttribute("aria-describedby");
  return id === null ? null : document.getElementById(id)?.textContent;
}

describe("AgentsPage", () => {
  it("the fixtures parse with the core schema", () => {
    agentsViewSchema.parse(agentsFixture);
    agentsViewSchema.parse(agentsProjectFixture);
  });

  it("saves bounded working preferences for one process and clears a preferences-only entry", async () => {
    const onSave = vi.fn<AgentsPageProps["onSave"]>();
    const view = { ...agentsFixture, defaults: {} };
    const { rerender } = renderPage({ view, onSave });
    edit("Build");
    const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Working preferences" });
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save Build" });
    const guidance = "Compare two options.\nAsk in German.";
    expect(field.maxLength).toBe(MAX_AGENT_GUIDANCE);
    expect(hintOf(field)).toContain("start or resume");
    fireEvent.change(field, { target: { value: "  " } });
    expect(save.disabled).toBe(true);
    fireEvent.change(field, { target: { value: `  ${guidance}  ` } });
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledWith("core/build", { guidance });
    rerender(
      <AgentsPage view={{ ...view, defaults: { "core/build": { guidance } } }} onSave={onSave} />,
    );
    expect(await screen.findByText("Saved.")).toBeTruthy();
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.click(save);
    expect(onSave).toHaveBeenLastCalledWith("core/build", null);
  });

  it("shows inherited preferences, replaces them for a project and restores them without losing T3", async () => {
    const onSave = vi.fn<AgentsPageProps["onSave"]>();
    const guidance = "Ask before changing a public API.";
    const own = "Ask in German.";
    const runtime = {
      worker: { kind: "t3", modelSelection: { instanceId: "local", model: "agent-1" } },
    } as const;
    const view = {
      ...agentsProjectFixture,
      defaults: { "core/build": { guidance } },
      overrides: { "core/build": { runtime } },
    };
    const { rerender } = renderPage({ view, onSave });
    expect(summaryOf("Build", "Preferences").getByText(guidance)).toBeTruthy();
    edit("Build");
    const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Working preferences" });
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save Build" });
    expect(field.value).toBe("");
    expect(hintOf(field)).toContain("Using the default");
    expect(hintOf(field)).toContain(guidance);
    fireEvent.change(field, { target: { value: own } });
    fireEvent.click(screen.getByRole("button", { name: "Close Build" }));
    expect(summaryOf("Build", "Preferences").getByText(own)).toBeTruthy();
    edit("Build");
    expect(field.value).toBe(own);
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledWith("core/build", { runtime, guidance: own });
    rerender(
      <AgentsPage
        view={{ ...view, overrides: { "core/build": { runtime, guidance: own } } }}
        onSave={onSave}
      />,
    );
    expect(await screen.findByText("Saved.")).toBeTruthy();
    fireEvent.change(field, { target: { value: "" } });
    expect(hintOf(field)).toContain("Using the default");
    expect(hintOf(field)).toContain(guidance);
    fireEvent.click(save);
    expect(onSave).toHaveBeenLastCalledWith("core/build", { runtime });
  });

  it("saves the role harnesses and stage models of one process as its new entry", async () => {
    const onSave = vi.fn();
    const { rerender } = renderPage({ onSave });
    edit("Build");
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save Build" });
    expect(save.disabled).toBe(true);

    // The reviewer runs as an ACP agent, which starts no harness: its harness is kept and named,
    // with a way to clear it.
    expect(screen.queryByLabelText("Reviewer harness")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear Reviewer harness" }));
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
      // Untouched, the reviewer's runtime goes along with the other changes.
      runtime: { reviewer: { kind: "acp", command: 'claude-agent-acp --label "review desk"' } },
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
    edit("Build");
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
    edit("Build");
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
    edit("Build");
    const build = within(screen.getByRole("region", { name: "Build" }));
    // The worker runs in Pi and the reviewer as the ACP agent of all projects: neither starts a
    // harness, so neither shows the field; the reviewer's own harness is kept for herdr.
    expect(build.queryByLabelText("Worker harness")).toBeNull();
    expect(build.queryByLabelText("Reviewer harness")).toBeNull();
    expect(build.getByText("codex -m gpt-5.5").parentElement?.textContent).toBe(
      "The reviewer harness codex -m gpt-5.5 stays saved for when herdr runs this role.",
    );

    // codex is the project's own; claude still comes from all projects, named in its own row.
    const pr = stages("Build");
    expect(pr.getByLabelText<HTMLInputElement>("Model of PR, model 1").value).toBe("gpt-5.5-mini");
    const fromAll = within(pr.getByRole("group", { name: "claude in PR, from all projects" }));
    expect(fromAll.getByText("haiku")).toBeTruthy();
    expect(fromAll.getByText("From all projects")).toBeTruthy();
    fireEvent.click(fromAll.getByRole("button", { name: "Override claude for PR" }));
    expect(pr.queryByRole("group", { name: "claude in PR, from all projects" })).toBeNull();
    expect(pr.queryByRole("button", { name: "Override claude for PR" })).toBeNull();
    fireEvent.change(pr.getByLabelText("Model of PR, model 2"), { target: { value: "sonnet" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Build" }));
    expect(onSave).toHaveBeenCalledWith("core/build", {
      harness: { reviewer: "codex -m gpt-5.5" },
      runtime: { worker: { kind: "pi" } },
      stages: {
        pr: { codex: { model: "gpt-5.5-mini" }, claude: { model: "sonnet", effort: "low" } },
      },
    });
  });

  it("removes a process's entry when every field is emptied, and shows a refusal", async () => {
    const onSave = vi.fn(() => Promise.reject(new Error("invalid_input: nope")));
    renderPage({ onSave });
    edit("Build");
    const build = within(screen.getByRole("region", { name: "Build" }));
    fireEvent.change(build.getByLabelText("Reviewer runs in"), { target: { value: "" } });
    // Without its ACP agent the reviewer copies the prompt, so its harness field shows again.
    for (const field of build.getAllByLabelText(/^(Worker|Reviewer) harness$/)) {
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

describe("Agent plugins", () => {
  const herdr: AgentRuntimeInfo = {
    id: "herdr",
    pluginId: "herdr",
    name: "herdr",
    description: null,
    enabled: true,
    fields: [],
  };
  const t3: AgentRuntimeInfo = {
    id: "t3",
    pluginId: "t3",
    name: "T3 Code",
    description: "Follow supervised threads.",
    enabled: false,
    fields: [],
  };
  const custom: AgentRuntimeInfo = {
    id: "plugin/desk",
    pluginId: "desk",
    name: "Workbench",
    description: null,
    enabled: true,
    fields: [
      {
        key: "team",
        label: "Team",
        required: true,
        help: "Choose your team.",
        placeholder: "Backend",
      },
      { key: "region", label: "Region" },
    ],
  };
  const build = () => within(screen.getByRole("region", { name: "Build" }));

  it("only offers active plugins, mounts no T3 client while inactive and uses herdr explicitly with its default off", () => {
    const onSave = vi.fn();
    const view = agentsViewSchema.parse({ ...agentsFixture, defaults: {}, runtimes: [herdr, t3] });
    // Deliberately no query provider. Mounting the sign-in component would make a request.
    renderPage({ view, onSave, t3Connection: <T3Connection /> });
    expect(screen.getByRole("link", { name: "Review T3 Code plugin" }).getAttribute("href")).toBe(
      "/plugins/t3",
    );
    expect(screen.getByRole("link", { name: "Manage herdr plugin" }).getAttribute("href")).toBe(
      "/plugins/herdr",
    );
    expect(screen.queryByText("Connect T3 Code")).toBeNull();
    expect(screen.getByText("Follow supervised threads.")).toBeTruthy();
    edit("Build");
    const field = build().getByLabelText<HTMLSelectElement>("Worker runs in");
    expect([...field.options].map((opt) => opt.value)).toEqual(["", "acp", "pi", "herdr"]);
    expect(build().queryByLabelText("Worker harness")).toBeNull();
    fireEvent.change(field, { target: { value: "herdr" } });
    expect(build().getByLabelText("Worker harness")).toBeTruthy();
    expect(summaryOf("Build", "Worker").getByText("herdr terminal")).toBeTruthy();
    expect(summaryOf("Build", "Reviewer").getByText("Copy the prompt")).toBeTruthy();
    fireEvent.click(build().getByRole("button", { name: "Save Build" }));
    expect(onSave).toHaveBeenCalledWith("core/build", { runtime: { worker: { kind: "herdr" } } });
  });

  it("keeps a disabled plugin and its options when saving other settings, even with a different default", () => {
    const onSave = vi.fn();
    const worker = { kind: "plugin/desk", options: { team: " Ops " } } as const;
    const reviewer = {
      kind: "t3",
      modelSelection: { instanceId: "provider", model: "mobile" },
    } as const;
    const view = {
      ...agentsFixture,
      defaults: { "core/build": { runtime: { worker, reviewer } } },
      runtimes: [herdr, t3, { ...custom, enabled: false }],
    };
    renderPage({ view, onSave, herdrEnabled: true });
    expect(summaryOf("Build", "Worker").getByText("Workbench")).toBeTruthy();
    expect(summaryOf("Build", "Worker").getByText(/Plugin inactive/)).toBeTruthy();
    edit("Build");
    const field = build().getByLabelText<HTMLSelectElement>("Worker runs in");
    expect(field.value).toBe("plugin/desk");
    expect(
      within(field).getByRole<HTMLOptionElement>("option", { name: /Workbench.*inactive/ })
        .disabled,
    ).toBe(true);
    expect(build().queryByLabelText("Worker Team")).toBeNull();
    expect(build().queryByText("Edit provider and model")).toBeNull();
    const guidance = "Review on mobile.";
    fireEvent.change(build().getByLabelText("Working preferences"), {
      target: { value: guidance },
    });
    fireEvent.click(build().getByRole("button", { name: "Save Build" }));
    expect(onSave).toHaveBeenCalledWith("core/build", { guidance, runtime: { worker, reviewer } });
  });

  it("blocks unsaved option changes when the runtime was disabled during editing", () => {
    const onSave = vi.fn();
    const worker = { kind: "plugin/desk", options: { team: "Ops" } } as const;
    const view = {
      ...agentsFixture,
      defaults: { "core/build": { runtime: { worker } } },
      runtimes: [custom],
    };
    const { rerender } = renderPage({ view, onSave });
    edit("Build");
    fireEvent.change(build().getByLabelText("Worker Team"), { target: { value: "QA" } });
    rerender(
      <AgentsPage view={{ ...view, runtimes: [{ ...custom, enabled: false }] }} onSave={onSave} />,
    );
    fireEvent.click(build().getByRole("button", { name: "Save Build" }));
    expect(onSave).not.toHaveBeenCalled();
    expect(build().getByText(/The worker plugin is inactive/)).toBeTruthy();
  });

  it("lets a role keep its current values while removing options retired in a plugin update", () => {
    const onSave = vi.fn();
    const worker = { kind: "plugin/desk", options: { team: "Ops", oldFlag: "private" } } as const;
    renderPage({
      view: {
        ...agentsFixture,
        defaults: { "core/build": { runtime: { worker } } },
        runtimes: [custom],
      },
      onSave,
    });
    edit("Build");
    expect(build().getByText("oldFlag")).toBeTruthy();
    expect(build().queryByText("private")).toBeNull();
    fireEvent.click(build().getByRole("button", { name: "Remove unused options" }));
    fireEvent.click(build().getByRole("button", { name: "Save Build" }));
    expect(onSave).toHaveBeenCalledWith("core/build", {
      runtime: { worker: { kind: "plugin/desk", options: { team: "Ops" } } },
    });
  });

  it("validates the manifest fields and scopes drafts to the selected provider and role", () => {
    const onSave = vi.fn();
    const second: AgentRuntimeInfo = {
      ...custom,
      id: "plugin/other",
      pluginId: "other",
      name: "Other",
    };
    const view = { ...agentsFixture, defaults: {}, runtimes: [custom, second] };
    renderPage({ view, onSave });
    edit("Build");
    const field = build().getByLabelText("Worker runs in");
    fireEvent.change(field, { target: { value: "plugin/desk" } });
    const team = build().getByLabelText<HTMLInputElement>("Worker Team");
    expect(team.placeholder).toBe("Backend");
    expect(team.required).toBe(true);
    expect(hintOf(team)).toContain("Choose your team.");
    expect(build().queryByLabelText("Reviewer Team")).toBeNull();
    expect(build().queryByLabelText("Worker command")).toBeNull();
    fireEvent.change(build().getByLabelText("Worker Region"), { target: { value: " EU " } });
    const save = build().getByRole("button", { name: "Save Build" });
    fireEvent.click(save);
    expect(build().getByRole("alert").textContent).toContain("Team");
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(team, { target: { value: " Backend " } });
    fireEvent.change(field, { target: { value: "plugin/other" } });
    expect(build().getByLabelText<HTMLInputElement>("Worker Team").value).toBe("");
    fireEvent.change(field, { target: { value: "plugin/desk" } });
    expect(build().getByLabelText<HTMLInputElement>("Worker Team").value).toBe(" Backend ");
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledWith("core/build", {
      runtime: { worker: { kind: "plugin/desk", options: { team: "Backend", region: "EU" } } },
    });
  });

  it("names a disabled inherited plugin, and offers its role fields after reactivation", () => {
    const view = {
      ...agentsProjectFixture,
      defaults: {
        "core/build": {
          runtime: { worker: { kind: "plugin/desk" as const, options: { team: "design" } } },
        },
      },
      overrides: {},
      runtimes: [{ ...custom, enabled: false }],
    };
    const { rerender } = renderPage({ view });
    edit("Build");
    const field = build().getByLabelText<HTMLSelectElement>("Worker runs in");
    expect(field.value).toBe("");
    expect(
      within(field).getByRole("option", { name: /As for all projects: Workbench .*inactive/ }),
    ).toBeTruthy();
    expect(
      build().getByRole("link", { name: "Review Workbench plugin" }).getAttribute("href"),
    ).toBe("/plugins/desk");
    rerender(<AgentsPage view={{ ...view, runtimes: [custom] }} onSave={() => undefined} />);
    expect(hintOf(field)).toContain("Inherits the Workbench setup");
    fireEvent.change(field, { target: { value: "plugin/desk" } });
    expect(build().getByLabelText<HTMLInputElement>("Worker Team").value).toBe("");
  });
});

describe("AgentsPage runtimes", () => {
  function build() {
    return within(screen.getByRole("region", { name: "Build" }));
  }

  it("runs a role headless with a quoted command and refuses an open quote", () => {
    const onSave = vi.fn();
    renderPage({ onSave });
    edit("Build");
    const runsIn = build().getByLabelText<HTMLSelectElement>("Worker runs in");
    expect(runsIn.value).toBe("");
    expect(within(runsIn).getByRole("option", { name: "Default: copy the prompt" })).toBeTruthy();
    expect(build().getByText(/While herdr is off, Start agent shows the prompt/)).toBeTruthy();

    fireEvent.change(runsIn, { target: { value: "pi" } });
    expect(build().queryByLabelText("Worker harness")).toBeNull();
    const command = build().getByLabelText<HTMLInputElement>("Worker command");
    // Empty, the field shows the default and its hint says the default runs.
    expect(command.placeholder).toBe("pi --mode rpc");
    expect(hintOf(command)).toBe(
      "Empty runs the default command, pi --mode rpc. Quote arguments as in a shell.",
    );
    fireEvent.change(command, { target: { value: 'pi --mode rpc --provider "my llm' } });
    fireEvent.click(screen.getByRole("button", { name: "Save Build" }));
    expect(screen.getByRole("alert").textContent).toBe(
      "Worker command: must be a program and its arguments; close every quote.",
    );
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.change(command, { target: { value: ' pi --mode rpc --provider "my llm" ' } });
    expect(hintOf(command)).toBe(
      "Runs instead of the default pi --mode rpc. Quote arguments as in a shell.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save Build" }));
    expect(onSave).toHaveBeenCalledWith(
      "core/build",
      expect.objectContaining({
        // The hidden harnesses go along: herdr starts them when a role runs there again.
        harness: { worker: "claude --model sonnet", reviewer: "claude --model opus --effort high" },
        runtime: {
          worker: { kind: "pi", command: 'pi --mode rpc --provider "my llm"' },
          reviewer: { kind: "acp", command: 'claude-agent-acp --label "review desk"' },
        },
      }),
    );
  });

  it("keeps the harness and the command a runtime does not use while switching", () => {
    const onSave = vi.fn();
    renderPage({ onSave, herdrEnabled: true });
    edit("Build");
    const runsIn = build().getByLabelText<HTMLSelectElement>("Worker runs in");
    fireEvent.change(build().getByLabelText("Worker harness"), { target: { value: "omp" } });

    fireEvent.change(runsIn, { target: { value: "acp" } });
    fireEvent.change(build().getByLabelText("Worker command"), {
      target: { value: "codex-acp --profile work" },
    });
    expect(summaryOf("Build", "Worker").getByText("codex-acp --profile work")).toBeTruthy();

    fireEvent.change(runsIn, { target: { value: "herdr" } });
    expect(build().getByLabelText<HTMLInputElement>("Worker harness").value).toBe("omp");
    expect(summaryOf("Build", "Worker").getByText("omp")).toBeTruthy();

    fireEvent.change(runsIn, { target: { value: "acp" } });
    expect(build().getByLabelText<HTMLInputElement>("Worker command").value).toBe(
      "codex-acp --profile work",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save Build" }));
    expect(onSave).toHaveBeenCalledWith(
      "core/build",
      expect.objectContaining({
        harness: { worker: "omp", reviewer: "claude --model opus --effort high" },
        runtime: {
          worker: { kind: "acp", command: "codex-acp --profile work" },
          reviewer: { kind: "acp", command: 'claude-agent-acp --label "review desk"' },
        },
      }),
    );
  });

  it("keeps herdr as a choice while it is off and explains the manual start", () => {
    const onSave = vi.fn();
    renderPage({ onSave });
    edit("Build");
    const runsIn = build().getByLabelText<HTMLSelectElement>("Reviewer runs in");
    expect(build().getByLabelText<HTMLInputElement>("Reviewer command").value).toBe(
      'claude-agent-acp --label "review desk"',
    );
    expect(
      within(runsIn).getByRole("option", { name: "herdr terminal (off, copies the prompt)" }),
    ).toBeTruthy();
    fireEvent.change(runsIn, { target: { value: "herdr" } });
    expect(build().queryByLabelText("Reviewer command")).toBeNull();
    expect(build().getByLabelText<HTMLInputElement>("Reviewer harness").value).toBe(
      "claude --model opus --effort high",
    );
    expect(build().getByText(/herdr is off in General/)).toBeTruthy();
    expect(summaryOf("Build", "Reviewer").getByText("herdr is off")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save Build" }));
    // The ACP command is not saved with herdr, which starts the harness.
    expect(onSave).toHaveBeenCalledWith(
      "core/build",
      expect.objectContaining({ runtime: { reviewer: { kind: "herdr" } } }),
    );

    cleanup();
    renderPage({ herdrEnabled: true });
    edit("Build");
    const worker = build().getByLabelText<HTMLSelectElement>("Worker runs in");
    expect(within(worker).getByRole("option", { name: "Default: herdr terminal" })).toBeTruthy();
    expect(within(worker).getByRole("option", { name: "herdr terminal" })).toBeTruthy();
  });

  it("shows a project the runtime of all projects and resets its own to it", () => {
    const onSave = vi.fn();
    renderPage({ view: agentsProjectFixture, onSave });
    edit("Build");
    const reviewer = build().getByLabelText<HTMLSelectElement>("Reviewer runs in");
    expect(reviewer.value).toBe("");
    expect(
      within(reviewer).getByRole("option", { name: "As for all projects: ACP agent, headless" }),
    ).toBeTruthy();
    expect(hintOf(reviewer)).toBe(
      'Inherits claude-agent-acp --label "review desk" from all projects.',
    );
    expect(build().queryByLabelText("Reviewer command")).toBeNull();

    const worker = build().getByLabelText<HTMLSelectElement>("Worker runs in");
    expect(worker.value).toBe("pi");
    expect(build().getByLabelText<HTMLInputElement>("Worker command").placeholder).toBe(
      "pi --mode rpc",
    );
    fireEvent.change(worker, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Build" }));
    expect(onSave).toHaveBeenCalledWith("core/build", {
      harness: { reviewer: "codex -m gpt-5.5" },
      stages: { pr: { codex: { model: "gpt-5.5-mini" } } },
    });
  });
});

describe("AgentsPage overview", () => {
  it("summarizes where each role runs while folded, and unfolds a process to edit it", () => {
    renderPage();
    // Folded: the summary shows, the editor does not.
    expect(screen.queryByRole("button", { name: "Save Build" })).toBeNull();
    expect(summaryOf("Build", "Worker").getByText("Copy the prompt")).toBeTruthy();
    expect(summaryOf("Build", "Worker").getByText("default")).toBeTruthy();
    expect(summaryOf("Build", "Reviewer").getByText("ACP agent")).toBeTruthy();
    expect(
      summaryOf("Build", "Reviewer").getByText('claude-agent-acp --label "review desk"'),
    ).toBeTruthy();
    // A configured command is not called the default one.
    expect(summaryOf("Build", "Reviewer").queryByText("default command")).toBeNull();
    expect(summaryOf("Refine", "Worker").getByText("Copy the prompt")).toBeTruthy();

    const toggle = screen.getByRole("button", { name: "Edit Build" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe("Close");
    expect(screen.getByRole("button", { name: "Save Build" })).toBeTruthy();
    // Refine stays folded.
    expect(screen.queryByRole("button", { name: "Save Refine" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close Build" }));
    expect(screen.queryByRole("button", { name: "Save Build" })).toBeNull();
  });

  it("names a project's inherited and default runtimes and the harness herdr starts", () => {
    renderPage({ view: agentsProjectFixture, herdrEnabled: true });
    const worker = summaryOf("Build", "Worker");
    expect(worker.getByText("Pi in RPC mode")).toBeTruthy();
    expect(worker.getByText("pi --mode rpc")).toBeTruthy();
    expect(worker.getByText("default command")).toBeTruthy();
    const reviewer = summaryOf("Build", "Reviewer");
    expect(reviewer.getByText("ACP agent")).toBeTruthy();
    expect(reviewer.getByText("from all projects")).toBeTruthy();
    // Refine sets nothing: herdr starts the project's harness.
    const refine = summaryOf("Refine", "Worker");
    expect(refine.getByText("herdr terminal")).toBeTruthy();
    expect(refine.getByText("default")).toBeTruthy();
    expect(refine.getByText("claude")).toBeTruthy();
    expect(refine.getByText("project’s harness")).toBeTruthy();
  });

  it("keeps a folded draft and jumps back to it from the unsaved bar", () => {
    renderPage({ scheduler: settingsFixture.config.scheduler, onSchedulerSave: () => undefined });
    expect(screen.queryByRole("complementary", { name: "Unsaved changes" })).toBeNull();
    edit("Build");
    const build = within(screen.getByRole("region", { name: "Build" }));
    fireEvent.change(build.getByLabelText("Worker harness"), {
      target: { value: "omp" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Close Build" }));
    expect(build.getByText("Unsaved changes")).toBeTruthy();
    const bar = () => within(screen.getByRole("complementary", { name: "Unsaved changes" }));
    expect(bar().getByText("Unsaved changes in Build.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Agents at once"), { target: { value: "8" } });
    expect(bar().getByText("Unsaved changes in Limits and Build.")).toBeTruthy();
    fireEvent.click(bar().getByRole("button", { name: "Go to Limits" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Agents at once"));

    fireEvent.click(bar().getByRole("button", { name: "Go to Build" }));
    const toggle = screen.getByRole("button", { name: "Close Build" });
    expect(document.activeElement).toBe(toggle);
    expect(build.getByLabelText<HTMLInputElement>("Worker harness").value).toBe("omp");

    fireEvent.click(build.getByRole("button", { name: "Discard changes" }));
    expect(bar().getByText("Unsaved changes in Limits.")).toBeTruthy();
    const limits = within(screen.getByRole("region", { name: "Limits" }));
    fireEvent.click(limits.getByRole("button", { name: "Discard changes" }));
    expect(screen.queryByRole("complementary", { name: "Unsaved changes" })).toBeNull();
  });

  it("offers no editor for a process no agent works", () => {
    renderPage({
      view: {
        ...agentsFixture,
        processes: [
          {
            ref: "acme/intake",
            title: "Intake",
            kind: "intake",
            stages: [
              { id: "inbox", title: "Inbox", driver: "human", role: null, skill: null },
              { id: "done", title: "Done", driver: null, role: null, skill: null },
            ],
          },
        ],
      },
    });
    const intake = within(screen.getByRole("region", { name: "Intake" }));
    expect(intake.getByText("No agent works in this process.")).toBeTruthy();
    expect(intake.queryByRole("button")).toBeNull();
  });
});

describe("AgentsPage limits", () => {
  it("refuses limits out of bounds and saves the whole scheduler", async () => {
    const onSchedulerSave = vi.fn();
    const { rerender } = renderPage({
      scheduler: settingsFixture.config.scheduler,
      onSchedulerSave,
    });
    const atOnce = screen.getByLabelText<HTMLInputElement>("Agents at once");
    const retries = screen.getByLabelText<HTMLInputElement>("Retries after a failure");
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save limits" });
    expect(save.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Restore defaults" })).toBeNull();

    fireEvent.change(atOnce, { target: { value: "51" } });
    fireEvent.change(retries, { target: { value: "" } });
    fireEvent.click(save);
    expect(screen.getByText("must be at most 50.")).toBeTruthy();
    expect(screen.getByText("must be a whole number.")).toBeTruthy();
    expect(atOnce.getAttribute("aria-invalid")).toBe("true");
    expect(onSchedulerSave).not.toHaveBeenCalled();

    fireEvent.change(atOnce, { target: { value: "8" } });
    fireEvent.change(retries, { target: { value: "6" } });
    fireEvent.click(save);
    expect(screen.getByText("must be at most 5.")).toBeTruthy();

    fireEvent.change(retries, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Start agents for new ready tasks" }));
    fireEvent.click(save);
    expect(onSchedulerSave).toHaveBeenCalledWith({
      maxConcurrentAgents: 8,
      maxRetries: 2,
      autoLaunch: true,
    });
    const saved = { maxConcurrentAgents: 8, maxRetries: 2, autoLaunch: true };
    rerender(
      <AgentsPage
        view={agentsFixture}
        onSave={() => undefined}
        scheduler={saved}
        onSchedulerSave={onSchedulerSave}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("Saved.")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }));
    expect(atOnce.value).toBe("5");
    expect(retries.value).toBe("0");
    fireEvent.click(save);
    expect(onSchedulerSave).toHaveBeenLastCalledWith({
      maxConcurrentAgents: 5,
      maxRetries: 0,
      autoLaunch: false,
    });
  });

  it("shows a project the limits of all projects without editing them", () => {
    renderPage({
      view: agentsProjectFixture,
      scheduler: { maxConcurrentAgents: 1, maxRetries: 3, autoLaunch: true },
      onSchedulerSave: () => undefined,
    });
    expect(
      screen.getByText(
        "One agent works at a time. A failed automatic start is retried up to 3 times. New ready tasks get an agent on their own.",
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Agents at once")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save limits" })).toBeNull();
  });
});
