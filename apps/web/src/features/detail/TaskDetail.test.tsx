import type { TaskDetail as TaskDetailData } from "@fctry/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RpcError } from "../../lib/rpc.ts";
import { callsOf, promptOf } from "./actions.ts";
import { DETAIL_FIXTURES, FIXTURE_NOW } from "./fixtures.ts";
import type { SaveSpec } from "./SpecTab.tsx";
import { TaskDetail, type TaskDetailProps } from "./TaskDetail.tsx";

function renderFixture(id: string, overrides: Partial<TaskDetailProps> = {}) {
  const fixture = DETAIL_FIXTURES.find((entry) => entry.id === id);
  if (fixture === undefined) throw new Error(`no fixture ${id}`);
  const props: TaskDetailProps = {
    task: fixture.task,
    data: fixture.data,
    onTabChange: vi.fn(),
    onAction: vi.fn(),
    onBack: vi.fn(),
    boardHref: "/build",
    now: FIXTURE_NOW,
    ...overrides,
  };
  render(<TaskDetail {...props} />);
  return props;
}

afterEach(cleanup);

describe("TaskDetail", () => {
  it("offers the three resolutions to a task that needs a human and asks for a note first", () => {
    const props = renderFixture("needs-human");
    const header = document.querySelector("header");
    if (header === null) throw new Error("no header");
    const buttons = within(header)
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(buttons).toEqual(["Override and advance", "Cancel task", "Send back to build"]);

    fireEvent.click(screen.getByRole("button", { name: "Send back to build" }));
    const dialog = screen.getByRole("dialog", { name: "Send back to build" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send back to build" }));
    expect(props.onAction).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/Note for the agent is required/)).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText("Note for the agent"), {
      target: { value: "  Do not retry on a caller abort.  " },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send back to build" }));
    expect(props.onAction).toHaveBeenCalledWith("retry", "Do not retry on a caller abort.");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("cancels with an empty note as null", () => {
    const props = renderFixture("needs-human");
    fireEvent.click(screen.getByRole("button", { name: "Cancel task" }));
    const dialog = screen.getByRole("dialog", { name: "Cancel task" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel task" }));
    expect(props.onAction).toHaveBeenCalledWith("cancel", null);
  });

  it("returns to the board on Esc, but not while typing", () => {
    const props = renderFixture("refine-spec", { tab: "spec", onSaveSpec: vi.fn() });
    fireEvent.click(screen.getByRole("button", { name: "Edit spec" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Spec" }), { key: "Escape" });
    expect(props.onBack).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  it("shows the process's tabs and the primary action of its stage", () => {
    const props = renderFixture("refine-spec");
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Ticket",
      "Decisions",
      "Spec",
      "Activity",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Approve spec" }));
    expect(props.onAction).toHaveBeenCalledWith("approve-spec", null);
  });

  it("lets a human choose findings to post only on a pull request review in triage", () => {
    const onSelectFindings = vi.fn();
    renderFixture("review-triage", { tab: "review", onSelectFindings });
    const box = screen.getByRole("checkbox", { name: "Post R1-F3" });
    fireEvent.click(box);
    expect(onSelectFindings).toHaveBeenCalledWith([{ id: "R1-F3", post: true }]);
    cleanup();
    renderFixture("reviewing", { tab: "review", onSelectFindings });
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("starts a ready build task, which has no gate run and no proof yet", () => {
    const props = renderFixture("ready", { tab: "gates" });
    expect(
      screen.getByText("No gate has run. The gate starts when the task moves to Validating."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start build" }));
    expect(props.onAction).toHaveBeenCalledWith("start", null);
    cleanup();
    renderFixture("ready", { tab: "proofs" });
    expect(screen.getAllByText(/^No proof yet\./)).toHaveLength(4);
  });

  it("offers to continue a stale task and says no agent is attached", () => {
    const props = renderFixture("stale");
    expect(screen.getByText("No agent attached")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Pause task" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue task" }));
    expect(props.onAction).toHaveBeenCalledWith("continue", null);
  });

  it("offers Copy prompt beside Start build and Continue task only, and only when the page copies", () => {
    const onCopyPrompt = vi.fn();
    renderFixture("ready", { onCopyPrompt });
    fireEvent.click(screen.getByRole("button", { name: "Copy prompt" }));
    expect(onCopyPrompt).toHaveBeenCalledWith("start");
    cleanup();
    renderFixture("stale", { onCopyPrompt });
    fireEvent.click(screen.getByRole("button", { name: "Copy prompt" }));
    expect(onCopyPrompt).toHaveBeenLastCalledWith("continue");
    cleanup();
    renderFixture("reviewing", { onCopyPrompt });
    expect(screen.queryByRole("button", { name: "Copy prompt" })).toBeNull();
    cleanup();
    renderFixture("ready");
    expect(screen.queryByRole("button", { name: "Copy prompt" })).toBeNull();
  });

  it("tells a missing worktree of a finished task apart from one not created yet", () => {
    renderFixture("merged", { tab: "changes" });
    expect(screen.getByText("The worktree was removed when the task finished.")).toBeTruthy();
    cleanup();
    renderFixture("ready", { tab: "changes" });
    expect(
      screen.getByText("This task has no worktree yet. Starting the task creates it."),
    ).toBeTruthy();
  });

  it("writes one sentence per start, naming the agent", () => {
    renderFixture("paused", { tab: "activity" });
    expect(screen.getAllByText("claude started a worker session.")).toHaveLength(1);
    expect(screen.queryByText("Started a worker session.")).toBeNull();
  });

  it("shows which findings were posted once a pull request review is past triage", () => {
    const base = DETAIL_FIXTURES.find((entry) => entry.id === "review-triage");
    if (base === undefined) throw new Error("no review-triage fixture");
    renderFixture("review-triage", {
      task: { ...base.task, stage: "posting" },
      tab: "review",
      onSelectFindings: vi.fn(),
    });
    expect(screen.queryByRole("checkbox")).toBeNull();
    const findings = within(screen.getByRole("list", { name: "Findings of round 1" }));
    expect(findings.getAllByText("Posted")).toHaveLength(2);
    expect(findings.getAllByText("Not posted")).toHaveLength(2);
  });

  it("does not offer to edit the spec of a finished task", () => {
    renderFixture("merged", { tab: "spec", onSaveSpec: vi.fn() });
    expect(screen.queryByRole("button", { name: "Edit spec" })).toBeNull();
    cleanup();
    renderFixture("red-gate", { tab: "spec", onSaveSpec: vi.fn() });
    expect(screen.getByRole("button", { name: "Edit spec" })).toBeTruthy();
  });

  it("places an action error right under the verdict bar", () => {
    renderFixture("refine-spec", { error: "Spec is not valid. Fix the Goal, then approve again." });
    const alert = screen.getByRole("alert");
    expect(alert.previousElementSibling?.firstElementChild?.getAttribute("role")).toBe("status");
  });

  it("names every CI step with its state, merge conflicts and staleness in the fact rail", () => {
    const fixture = DETAIL_FIXTURES.find((entry) => entry.id === "maintain-ready");
    if (fixture === undefined) throw new Error("no fixture maintain-ready");
    renderFixture("maintain-ready", {
      task: {
        ...fixture.task,
        pr: {
          number: 52,
          url: "https://github.com/acme/aletha/pull/52",
          state: "open",
          ci: "failing",
          checks: [
            { name: "lint", state: "passing" },
            { name: "test", state: "failing", url: "https://github.com/acme/aletha/runs/7" },
          ],
          conflicts: true,
          behind: 3,
        },
      },
    });
    const rail = screen.getByRole("complementary", { name: "Facts" });
    const facts = rail.textContent.replace(/\s+/g, " ");
    expect(facts).toContain("checks failing");
    expect(facts).toContain("lint passing");
    expect(facts).toContain("test failing");
    expect(facts).toContain("Merge conflicts");
    expect(facts).toContain("Stale: 3 commits behind its base");
    expect(within(rail).getByRole("link", { name: "test" }).getAttribute("href")).toBe(
      "https://github.com/acme/aletha/runs/7",
    );
    expect(within(rail).queryByRole("link", { name: "lint" })).toBeNull();
  });

  it("renders the HTML of a pull request description without scripts, handlers or script links", async () => {
    const fixture = DETAIL_FIXTURES.find((entry) => entry.id === "maintain-ready");
    if (fixture === undefined) throw new Error("no fixture maintain-ready");
    renderFixture("maintain-ready", {
      task: {
        ...fixture.task,
        ticket: {
          source: "github:acme/aletha#52",
          title: "Bump vitest from 5.1.2 to 5.2.0",
          body: [
            "Bumps [vitest](https://github.com/vitest-dev/vitest) from 5.1.2 to 5.2.0.",
            "<details>",
            "<summary>Release notes</summary>",
            "<blockquote>",
            "<h2>v5.2.0</h2>",
            '<ul><li>Faster <a href="javascript:alert(1)">watch mode</a></li></ul>',
            "</blockquote>",
            "</details>",
            '<img src="https://example.com/badge.svg" onerror="alert(1)">',
            "<script>alert(1)</script>",
          ].join("\n"),
        },
      },
    });
    const panel = screen.getByRole("tabpanel");
    expect((await within(panel).findByText("Release notes")).tagName).toBe("SUMMARY");
    expect(within(panel).getByRole("heading", { name: "v5.2.0" })).toBeTruthy();
    expect(within(panel).getByText("watch mode")).toBeTruthy();
    // A remote image waits for the reader; it is never fetched with its handler.
    expect(panel.querySelector("img")).toBeNull();
    expect(within(panel).getByRole("button", { name: /example\.com/ })).toBeTruthy();
    expect(panel.innerHTML).not.toContain("alert");
    expect(panel.querySelector("script")).toBeNull();
  });
});

function header(): HTMLElement {
  const found = document.querySelector("header");
  if (found === null) throw new Error("no header");
  return found;
}

function headerButtons(): (string | null)[] {
  return within(header())
    .getAllByRole("button")
    .map((button) => button.textContent);
}

function fixtureTask(id: string): TaskDetailData {
  const found = DETAIL_FIXTURES.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`no fixture ${id}`);
  return found.task;
}

describe("TaskDetail actions", () => {
  it("offers only Reopen task on a cancelled task", () => {
    const props = renderFixture("cancelled");
    expect(headerButtons()).toEqual(["Reopen task"]);
    fireEvent.click(screen.getByRole("button", { name: "Reopen task" }));
    expect(props.onAction).toHaveBeenCalledWith("reopen", null);
  });

  it("offers Write spec instead of Start build when the start needs a spec, and opens the editor", () => {
    const props = renderFixture("ready-no-spec", { tab: "spec", onSaveSpec: vi.fn() });
    expect(screen.queryByRole("button", { name: "Start build" })).toBeNull();
    fireEvent.click(within(header()).getByRole("button", { name: "Write spec" }));
    expect(props.onTabChange).toHaveBeenCalledWith("spec");
    const editor = screen.getByRole("textbox", { name: "Spec" });
    expect(document.activeElement).toBe(editor);
  });

  it("starts the inbox of a fix, which needs no spec, with Start", () => {
    const props = renderFixture("fix-inbox");
    expect(headerButtons()).toEqual(["Add note for the agent", "Cancel task", "Start"]);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(props.onAction).toHaveBeenCalledWith("start", null);
  });

  it("lets a human pause, note or cancel a task an agent works on", () => {
    const props = renderFixture("many-files");
    expect(headerButtons()).toEqual(["Add note for the agent", "Cancel task", "Pause task"]);
    fireEvent.click(screen.getByRole("button", { name: "Add note for the agent" }));
    const dialog = screen.getByRole("dialog", { name: "Add note for the agent" });
    fireEvent.change(within(dialog).getByLabelText("Note for the agent"), {
      target: { value: "Keep the old signature." },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add note for the agent" }));
    expect(props.onAction).toHaveBeenCalledWith("note", "Keep the old signature.");
  });

  it("disables Approve spec while the spec is invalid, and sends it back to grilling with a note", () => {
    const task = fixtureTask("refine-spec");
    const props = renderFixture("refine-spec", { task: { ...task, spec_md: "## Goal\nbroken" } });
    const approve = screen.getByRole("button", { name: "Approve spec" });
    expect(approve.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("status").textContent).toMatch(/^The spec is not valid yet: /);

    fireEvent.click(screen.getByRole("button", { name: "Send back to grilling" }));
    const dialog = screen.getByRole("dialog", { name: "Send back to grilling" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send back to grilling" }));
    expect(props.onAction).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText("Note for the agent"), {
      target: { value: "Ask about version bumps." },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send back to grilling" }));
    expect(props.onAction).toHaveBeenCalledWith("send-back", "Ask about version bumps.");
  });

  it("asks before posting a review and counts the chosen findings", () => {
    const onSelectFindings = vi.fn();
    const props = renderFixture("review-triage", { onSelectFindings });
    expect(screen.getByText("2 of 4 selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(onSelectFindings).toHaveBeenCalledWith([
      { id: "R1-F1", post: true },
      { id: "R1-F2", post: true },
      { id: "R1-F3", post: true },
      { id: "R1-F4", post: true },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Post review" }));
    const dialog = screen.getByRole("dialog", { name: "Post review" });
    expect(
      within(dialog).getByText("This posts 2 of 4 findings to pull request #431 under your name."),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Post review" }));
    expect(props.onAction).toHaveBeenCalledWith("post-review", null);
  });

  it("does not post a review with nothing chosen unless the human posts it without findings", () => {
    const fixture = DETAIL_FIXTURES.find((entry) => entry.id === "review-triage");
    if (fixture?.data.review === undefined) throw new Error("no review fixture");
    const review = {
      ...fixture.data.review,
      rounds: fixture.data.review.rounds.map((round) => ({
        ...round,
        findings: round.findings.map((finding) => ({ ...finding, post: false })),
      })),
    };
    const props = renderFixture("review-triage", {
      data: { ...fixture.data, review },
      onSelectFindings: vi.fn(),
    });
    expect(screen.getByText("0 of 4 selected")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Post review" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Post without findings" }));
    const dialog = screen.getByRole("dialog", { name: "Post without findings" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Post without findings" }));
    expect(props.onAction).toHaveBeenCalledWith("post-empty", null);
  });

  it("leaves the round count out of a review whose process has no fix rounds", () => {
    renderFixture("review-triage", { tab: "review" });
    expect(screen.getByRole("heading", { name: "Review" })).toBeTruthy();
    cleanup();
    renderFixture("needs-human", { tab: "review" });
    expect(screen.getByRole("heading", { name: "Round 3 of 3" })).toBeTruthy();
  });

  it("explains a stage that waits for a merge and makes Mark as merged its primary action", () => {
    const props = renderFixture("maintain-ready", { mergeHint: true });
    expect(headerButtons()).toEqual(["Add note for the agent", "Cancel task", "Mark as merged"]);
    expect(header().querySelector("button:last-child")?.textContent).toBe("Mark as merged");
    expect(screen.getByText(/Merge pull request #52, then mark it as merged here\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open pull request" }).getAttribute("href")).toBe(
      "https://github.com/acme/aletha/pull/52",
    );
    expect(screen.getByRole("link", { name: "Enable the GitHub connector" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mark as merged" }));
    const dialog = screen.getByRole("dialog", { name: "Mark as merged" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Mark as merged" }));
    expect(props.onAction).toHaveBeenCalledWith("mark-merged", null);
  });
});

describe("TaskDetail tabs and facts", () => {
  it("opens the tab that shows why the task needs the human when no tab is asked for", () => {
    renderFixture("refine-spec");
    expect(screen.getByRole("tab", { name: "Spec" }).getAttribute("aria-selected")).toBe("true");
    cleanup();
    renderFixture("needs-human");
    expect(screen.getByRole("tab", { name: "Review" }).getAttribute("aria-selected")).toBe("true");
    cleanup();
    renderFixture("needs-human", { tab: "gates" });
    expect(screen.getByRole("tab", { name: "Gates" }).getAttribute("aria-selected")).toBe("true");
  });

  it("shows a tab's load error instead of its loading line", () => {
    const fixture = DETAIL_FIXTURES.find((entry) => entry.id === "refine-spec");
    if (fixture === undefined) throw new Error("no fixture");
    renderFixture("refine-spec", {
      data: { decisions: fixture.data.decisions ?? [] },
      tab: "spec",
      errors: { spec: "The daemon failed to read the spec." },
    });
    expect(screen.getByRole("alert").textContent).toBe("The daemon failed to read the spec.");
    expect(screen.queryByText("Loading the spec.")).toBeNull();
  });

  it("does not leave the page on Esc from a field inside a plugin's shadow DOM", () => {
    const props = renderFixture("ready");
    const host = document.createElement("fctry-demo-tab");
    document.body.append(host);
    const input = document.createElement("input");
    host.attachShadow({ mode: "open" }).append(input);
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
    );
    expect(props.onBack).not.toHaveBeenCalled();
    host.remove();
  });

  it("names the pull request a review task reviews and links the task it was made from", () => {
    const onOpenTask = vi.fn();
    renderFixture("review-triage", { onOpenTask });
    const rail = screen.getByRole("complementary", { name: "Facts" });
    expect(within(rail).getByRole("link", { name: "#431" }).getAttribute("href")).toBe(
      "https://github.com/acme/aletha/pull/431",
    );
    cleanup();
    renderFixture("ready", { onOpenTask });
    const parent = within(screen.getByRole("complementary", { name: "Facts" })).getByRole("link", {
      name: "F-2 Retry on timeout",
    });
    fireEvent.click(parent);
    expect(onOpenTask).toHaveBeenCalledWith("/refine/F-2");
  });

  it("answers an open question with the recommended answer", async () => {
    const onAnswerDecision = vi.fn(() => Promise.resolve());
    renderFixture("refine-question", { onAnswerDecision });
    expect(screen.getByRole("tab", { name: "Decisions" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    expect(await screen.findByText(/Write an answer/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use recommended" }));
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    expect(onAnswerDecision).toHaveBeenCalledWith(
      "d5",
      "Yes. Approval resets only when the sha256 of a code file changes.",
    );
  });
});

describe("the spec editor", () => {
  function openEditor(id: string, onSaveSpec: SaveSpec) {
    renderFixture(id, { tab: "spec", onSaveSpec });
    fireEvent.click(screen.getByRole("button", { name: "Edit spec" }));
    return screen.getByRole("textbox", { name: "Spec" });
  }

  it("moves focus into the text and sends the hash of the spec it was loaded from", async () => {
    const onSaveSpec = vi.fn(() => Promise.resolve());
    const editor = openEditor("refine-spec", onSaveSpec);
    expect(document.activeElement).toBe(editor);
    fireEvent.change(editor, { target: { value: "## Goal\nchanged" } });
    fireEvent.click(screen.getByRole("button", { name: "Save spec" }));
    const fixture = DETAIL_FIXTURES.find((entry) => entry.id === "refine-spec");
    expect(onSaveSpec).toHaveBeenCalledWith("## Goal\nchanged", null, fixture?.data.spec?.hash);
    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: "Spec" })).toBeNull();
    });
  });

  it("stays open with the human's text when a save fails, and says why", async () => {
    const onSaveSpec = vi.fn(() =>
      Promise.reject(new Error("The daemon could not write the spec.")),
    );
    const editor = openEditor("refine-spec", onSaveSpec);
    fireEvent.change(editor, { target: { value: "## Goal\nmine" } });
    fireEvent.click(screen.getByRole("button", { name: "Save spec" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The daemon could not write the spec.",
    );
    expect(screen.getByRole("textbox", { name: "Spec" })).toHaveProperty("value", "## Goal\nmine");
  });

  it("tells the human the spec changed meanwhile and keeps their text when they load it", async () => {
    const conflict = new RpcError(
      "conflict",
      "The spec changed since it was loaded. Reload it and apply your edit again.",
    );
    const onSaveSpec = vi.fn(() =>
      Promise.reject(new Error(conflict.message, { cause: conflict })),
    );
    const fixture = DETAIL_FIXTURES.find((entry) => entry.id === "refine-spec");
    const spec = fixture?.data.spec;
    if (fixture === undefined || spec === undefined) throw new Error("no fixture");
    const props: TaskDetailProps = {
      task: fixture.task,
      data: fixture.data,
      tab: "spec",
      onTabChange: vi.fn(),
      onAction: vi.fn(),
      onBack: vi.fn(),
      boardHref: "/refine",
      now: FIXTURE_NOW,
      onSaveSpec,
    };
    const { rerender } = render(<TaskDetail {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit spec" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Spec" }), {
      target: { value: "## Goal\nmine" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save spec" }));
    expect(await screen.findByText("The spec changed while you edited it.")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Spec" })).toHaveProperty("value", "## Goal\nmine");
    // The newer spec arrives through the page's query; loading it keeps the human's text.
    const newer = { ...spec, markdown: "## Goal\ntheirs", hash: "b".repeat(64) };
    rerender(<TaskDetail {...props} data={{ ...fixture.data, spec: newer }} />);
    fireEvent.click(screen.getByRole("button", { name: "Load the new version" }));
    expect(screen.getByRole("textbox", { name: "Spec" })).toHaveProperty(
      "value",
      "## Goal\ntheirs",
    );
    expect(screen.getByRole("textbox", { name: "Your edit" })).toHaveProperty(
      "value",
      "## Goal\nmine",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save spec" }));
    expect(onSaveSpec).toHaveBeenLastCalledWith("## Goal\ntheirs", null, newer.hash);
  });

  it("asks for the reason at its field when frozen criteria change without one", () => {
    const onSaveSpec = vi.fn();
    const editor = openEditor("red-gate", onSaveSpec);
    const markdown = (editor as HTMLTextAreaElement).value.replace(
      "three attempts",
      "four attempts",
    );
    fireEvent.change(editor, { target: { value: markdown } });
    fireEvent.click(screen.getByRole("button", { name: "Save spec" }));
    expect(onSaveSpec).not.toHaveBeenCalled();
    expect(
      screen.getByLabelText("Why the proof criteria change").getAttribute("aria-invalid"),
    ).toBe("true");
    expect(screen.getByRole("textbox", { name: "Spec" })).toBeTruthy();
  });
});

describe("callsOf", () => {
  it("sends a note as feedback in an agent stage and as a note elsewhere", () => {
    expect(callsOf("note", fixtureTask("many-files"), "Keep it small.")).toEqual([
      {
        name: "feedback.add",
        input: { id: "B-21", items: [{ source: "human", body: "Keep it small." }] },
      },
    ]);
    expect(callsOf("note", fixtureTask("refine-spec"), "Later.")).toEqual([
      { name: "task.note", input: { id: "F-3", text: "Later." } },
    ]);
  });

  it("cancels an open task directly and a task that needs a human through its resolution", () => {
    expect(callsOf("cancel", fixtureTask("ready"), null)).toEqual([
      { name: "task.cancel", input: { id: "B-19" } },
    ]);
    expect(callsOf("cancel", fixtureTask("needs-human"), "Wrong ticket.")).toEqual([
      { name: "task.resolve", input: { id: "B-14", action: "cancel", note: "Wrong ticket." } },
    ]);
    expect(callsOf("reopen", fixtureTask("cancelled"), null)).toEqual([
      { name: "task.reopen", input: { id: "B-18" } },
    ]);
  });

  it("sends a spec back to grilling with the note as feedback first", () => {
    expect(callsOf("send-back", fixtureTask("refine-spec"), "Ask about bumps.")).toEqual([
      {
        name: "feedback.add",
        input: { id: "F-3", items: [{ source: "human", body: "Ask about bumps." }] },
      },
      { name: "task.advance", input: { id: "F-3", to: "grilling" } },
    ]);
    expect(callsOf("approve-spec", fixtureTask("refine-spec"), null)).toEqual([
      { name: "task.advance", input: { id: "F-3", to: "approved" } },
    ]);
  });

  it("posts the chosen findings, or none, then moves the review on", () => {
    const fixture = DETAIL_FIXTURES.find((entry) => entry.id === "review-triage");
    const review = fixture?.data.review;
    if (fixture === undefined || review === undefined) throw new Error("no fixture");
    const [select, advance] = callsOf("post-review", fixture.task, null, review);
    expect(select).toEqual({
      name: "review.select",
      input: {
        id: "R-7",
        findings: [
          { id: "R1-F1", post: true },
          { id: "R1-F2", post: true },
          { id: "R1-F3", post: false },
          { id: "R1-F4", post: false },
        ],
      },
    });
    expect(advance).toEqual({ name: "task.advance", input: { id: "R-7", to: "posting" } });
    const empty = callsOf("post-empty", fixture.task, null, review)[0];
    expect(
      empty?.name === "review.select" && empty.input.findings.every((entry) => !entry.post),
    ).toBe(true);
  });

  it("marks the pull request of a mergeable task as merged", () => {
    expect(callsOf("mark-merged", fixtureTask("maintain-ready"), null)).toEqual([
      {
        name: "pr.set",
        input: {
          id: "M-4",
          number: 52,
          url: "https://github.com/acme/aletha/pull/52",
          state: "merged",
        },
      },
    ]);
  });

  it("explains a retry by its reason: a review that keeps asking or a red gate", () => {
    expect(promptOf("retry", fixtureTask("needs-human"))?.sentence).toContain("one more fix round");
    const red = fixtureTask("red-gate");
    expect(
      promptOf("retry", {
        ...red,
        status: "needs_human",
        needs_human_reason: "Gate is still red after 3 rounds: lint",
      })?.sentence,
    ).toContain("red gate runs starts again");
  });
});
