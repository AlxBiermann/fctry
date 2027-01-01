import type { TaskDetail as TaskDetailData } from "@fctry/core";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RpcError } from "../../lib/rpc.ts";
import { Sidebar } from "../../shell/Sidebar.tsx";
import { actionLabel, callsOf, promptOf } from "./actions.ts";
import { DETAIL_FIXTURES, FIXTURE_NOW } from "./fixtures.ts";
import type { SaveSpec } from "./SpecTab.tsx";
import { TaskDetail, type TaskDetailProps } from "./TaskDetail.tsx";

// The sidebar's links need a router; a plain link keeps the Escape path under test.
vi.mock("../../shell/NavLink.tsx", () => ({
  NavLink: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

function fixtureProps(id: string, overrides: Partial<TaskDetailProps>): TaskDetailProps {
  const fixture = DETAIL_FIXTURES.find((entry) => entry.id === id);
  if (fixture === undefined) throw new Error(`no fixture ${id}`);
  return {
    task: fixture.task,
    data: fixture.data,
    onTabChange: vi.fn(),
    onAction: vi.fn(),
    onOverride: vi.fn(),
    onBack: vi.fn(),
    boardHref: "/build",
    now: FIXTURE_NOW,
    ...overrides,
  };
}

function renderFixture(id: string, overrides: Partial<TaskDetailProps> = {}) {
  const props = fixtureProps(id, overrides);
  render(<TaskDetail {...props} />);
  return props;
}

afterEach(cleanup);

describe("TaskDetail", () => {
  it("dismisses project search before the mobile menu or task, and returns focus to Menu after choosing", () => {
    const { onBack } = renderFixture("ready");
    const onProjectChange = vi.fn();
    render(
      <Sidebar
        projects={[{ id: "north-web", name: "Customer portal" }]}
        project={null}
        onProjectChange={onProjectChange}
      />,
    );
    const menu = screen.getByRole("button", { name: "Menu" });
    fireEvent.click(menu);
    const trigger = screen.getByRole("button", { name: "Project: All projects" });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Search projects" }), { key: "Escape" });
    expect(onBack).not.toHaveBeenCalled();
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(trigger);
    expect(onProjectChange).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    const search = screen.getByRole("combobox", { name: "Search projects" });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onProjectChange).toHaveBeenCalledWith("north-web");
    expect(menu.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(menu);
  });

  it("offers the three resolutions to a task that needs a human and asks for a note first", async () => {
    const props = renderFixture("needs-human");
    expect(screen.getByRole("button", { name: "Send back to building" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel task" })).toBeNull();
    const menu = openTaskActions();
    const override = screen.getByRole("button", { name: "Override and advance to PR" });
    expect(screen.getByRole("button", { name: "Cancel task" })).toBeTruthy();
    fireEvent.keyDown(override, { key: "Escape" });
    expect(document.activeElement).toBe(menu);
    expect(menu.getAttribute("aria-expanded")).toBe("false");
    expect(props.onBack).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Send back to building" }));
    const dialog = screen.getByRole("dialog", { name: "Send back to building" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send back to building" }));
    expect(props.onAction).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/Note for the agent is required/)).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText("Note for the agent"), {
      target: { value: "  Do not retry on a caller abort.  " },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send back to building" }));
    expect(props.onAction).toHaveBeenCalledWith("retry", "Do not retry on a caller abort.");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("keeps a failed note for retry and blocks dismissal and resubmission while pending", async () => {
    const first = Promise.withResolvers<undefined>();
    const onAction = vi.fn(() => Promise.resolve()).mockReturnValueOnce(first.promise);
    renderFixture("needs-human", { onAction });
    const name = "Send back to building";
    fireEvent.click(screen.getByRole("button", { name }));
    const dialog = screen.getByRole("dialog", { name });
    const confirm = within(dialog).getByRole("button", { name });
    const input = within(dialog).getByLabelText("Note for the agent");
    const note = "  Keep the abort signal.  ";
    fireEvent.change(input, { target: { value: note } });
    fireEvent.click(confirm);
    expect(confirm).toHaveProperty("disabled", true);
    expect(input).toHaveProperty("readOnly", true);
    expect(within(dialog).getByRole("button", { name: "Close" })).toHaveProperty("disabled", true);
    expect(fireEvent(dialog, new Event("cancel", { cancelable: true }))).toBe(false);
    fireEvent.click(confirm);
    expect(onAction).toHaveBeenCalledTimes(1);

    first.reject(new RpcError("conflict", "The task changed.", ["Check the stage and try again."]));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "Check the stage and try again.",
    );
    expect(input).toHaveProperty("value", note);
    expect(input).toHaveProperty("readOnly", false);
    fireEvent.click(confirm);
    expect(onAction).toHaveBeenCalledTimes(2);
    expect(onAction).toHaveBeenLastCalledWith("retry", note.trim());
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("shows a failed confirmation even when there is no note field", async () => {
    const onAction = vi.fn(() => Promise.reject(new Error("Choose findings again.")));
    renderFixture("review-triage", { onAction });
    const name = "Post review";
    fireEvent.click(screen.getByRole("button", { name }));
    const dialog = screen.getByRole("dialog", { name });
    fireEvent.click(within(dialog).getByRole("button", { name }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe("Choose findings again.");
    expect(within(dialog).getByRole("button", { name })).toHaveProperty("disabled", false);
  });

  it("cancels with an empty note as null", () => {
    const props = renderFixture("needs-human");
    openTaskActions();
    fireEvent.click(screen.getByRole("button", { name: "Cancel task" }));
    const dialog = screen.getByRole("dialog", { name: "Cancel task" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel task" }));
    expect(props.onAction).toHaveBeenCalledWith("cancel", null);
  });

  it("returns to the board on Esc, but not while typing or while a spec draft is open", () => {
    const props = fixtureProps("refine-spec", { tab: "spec", onSaveSpec: vi.fn() });
    const { rerender } = render(<TaskDetail {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit spec" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Spec" }), { key: "Escape" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    // The draft stays open on another tab, and Esc there still keeps the page.
    rerender(<TaskDetail {...props} tab="ticket" />);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(props.onBack).not.toHaveBeenCalled();
    rerender(<TaskDetail {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  it("does not show a dismissed dialog failure in the header again", async () => {
    const message = "The task changed.";
    const onAction = vi.fn(() => Promise.reject(new Error(message)));
    const props = fixtureProps("needs-human", { onAction });
    const { rerender } = render(<TaskDetail {...props} />);
    const name = "Cancel task";
    openTaskActions();
    fireEvent.click(screen.getByRole("button", { name }));
    const dialog = screen.getByRole("dialog", { name });
    fireEvent.click(within(dialog).getByRole("button", { name }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(message);
    // The page's action keeps the failure as its error, as the route's does.
    rerender(<TaskDetail {...props} error={message} />);
    expect(within(header()).queryByRole("alert")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(within(header()).queryByRole("alert")).toBeNull();
    // Opening a dialog again and closing it without confirming keeps the failure dismissed.
    openTaskActions();
    fireEvent.click(screen.getByRole("button", { name }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name })).getByRole("button", { name: "Close" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(within(header()).queryByRole("alert")).toBeNull();
    // A later failure with the same words is news again.
    rerender(<TaskDetail {...props} error={null} />);
    rerender(<TaskDetail {...props} error={message} />);
    expect(within(header()).getByRole("alert").textContent).toBe(message);
  });

  it("closes the mobile menu on Escape without leaving the task", () => {
    const { onBack } = renderFixture("ready");
    render(<Sidebar projects={[]} project={null} onProjectChange={vi.fn()} />);
    const menu = screen.getByRole("button", { name: "Menu" });
    fireEvent.click(menu);
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(screen.getByRole("link", { name: "Stats" }), { key: "Escape" });
    expect(menu.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(menu);
    expect(onBack).not.toHaveBeenCalled();
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(onBack).toHaveBeenCalledTimes(1);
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
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    expect(props.onAction).toHaveBeenCalledWith("start", null);
    cleanup();
    renderFixture("ready", { tab: "proofs" });
    expect(screen.getAllByText(/^No proof yet\./)).toHaveLength(4);
  });

  it("shows what the agent needs before the first prompt instead of Start or Copy", () => {
    const { task } = fixtureProps("ready", {});
    const reason = "Approval requested: Read project settings";
    renderFixture("ready", {
      onCopyPrompt: vi.fn(),
      task: {
        ...task,
        agent: {
          label: "Worker",
          harness: "claude-agent-acp",
          state: "blocked",
          runId: "run-1",
          run: { runtime: "acp", role: "worker", approval: true },
        },
        attention: { source: "blocked", reason, tab: "activity" },
      },
    });
    expect(screen.getByText(reason)).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Worker on ACP, waiting for approval" })
        .getAttribute("href"),
    ).toBe(`/agents?run=run-1&project=${task.project_id}`);
    expect(screen.queryByRole("button", { name: /Start agent|Copy prompt/ })).toBeNull();
  });

  it("offers to continue a stale task and says no agent is attached", () => {
    const props = renderFixture("stale");
    expect(screen.getByText("No agent attached")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Pause task" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Resume agent" }));
    expect(props.onAction).toHaveBeenCalledWith("continue", null);
  });

  it("offers Copy prompt under More task actions only for managed starts and resumes", () => {
    const onCopyPrompt = vi.fn();
    renderFixture("ready", { onCopyPrompt });
    openTaskActions();
    fireEvent.click(screen.getByRole("button", { name: "Copy prompt" }));
    expect(onCopyPrompt).toHaveBeenCalledWith("start");
    cleanup();
    renderFixture("stale", { onCopyPrompt });
    openTaskActions();
    fireEvent.click(screen.getByRole("button", { name: "Copy prompt" }));
    expect(onCopyPrompt).toHaveBeenLastCalledWith("continue");
    cleanup();
    renderFixture("reviewing", { onCopyPrompt });
    openTaskActions();
    expect(screen.queryByRole("button", { name: "Copy prompt" })).toBeNull();
    cleanup();
    renderFixture("ready");
    openTaskActions();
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

  it("links the pull request its verdict names, also on Changes where the fact rail is left out", () => {
    const { task } = fixtureProps("maintain-ready", {});
    const url = "https://github.com/acme/aletha/pull/52";
    renderFixture("maintain-ready", {
      task: { ...task, pr: { number: 52, url, state: "open", ci: "failing" } },
      tab: "changes",
    });
    expect(screen.queryByRole("complementary", { name: "Facts" })).toBeNull();
    const verdict = screen.getByText(/^Checks failing on pull request/);
    expect(verdict.textContent).toBe("Checks failing on pull request #52");
    expect(within(verdict).getByRole("link", { name: "#52" }).getAttribute("href")).toBe(url);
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

function openTaskActions() {
  const button = within(header()).getByRole("button", { name: "More task actions" });
  fireEvent.click(button);
  return button;
}

function fixtureTask(id: string): TaskDetailData {
  const found = DETAIL_FIXTURES.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`no fixture ${id}`);
  return found.task;
}

describe("TaskDetail actions", () => {
  it("moves a finished task with Move only by default and keeps paused when the stage changes", async () => {
    const props = renderFixture("merged");
    const { task } = props;
    openTaskActions();
    fireEvent.click(screen.getByRole("button", { name: "Move task…" }));
    const dialog = within(screen.getByRole("dialog", { name: "Move task" }));
    expect(dialog.getByRole("button", { name: "Move to Merged (done)" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      dialog.getByText(`${task.id} is already in Merged (done). Choose another stage or status.`),
    ).toBeTruthy();
    expect(dialog.getByRole("radio", { name: "Move only" })).toHaveProperty("checked", true);

    fireEvent.change(dialog.getByLabelText("Status"), { target: { value: "paused" } });
    expect(dialog.getByLabelText("Stage")).toHaveProperty("value", "ready");
    expect(dialog.getByRole("status").textContent).toBe(
      "Stage changed to Ready: only a done task sits in a final stage.",
    );
    fireEvent.change(dialog.getByLabelText("Stage"), { target: { value: "building" } });
    expect(dialog.getByLabelText("Status")).toHaveProperty("value", "paused");
    expect(dialog.getByRole("status").textContent).toBe("");

    const proceed = dialog.getByRole("radio", { name: "Move and continue" });
    expect(proceed).toHaveProperty("disabled", true);
    expect(
      dialog.getByText("Not available: A paused task waits until someone continues it."),
    ).toBeTruthy();
    expect(
      within(dialog.getByRole("list", { name: "What happens" })).getByText(
        "The task is paused in Building with a handover for the next agent.",
      ),
    ).toBeTruthy();
    fireEvent.change(dialog.getByLabelText("Reason (optional)"), { target: { value: " Redo " } });
    fireEvent.change(dialog.getByLabelText("Handover for the next agent (optional)"), {
      target: { value: " Start at the retry loop. " },
    });
    expect(props.onOverride).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Move to Building (paused)" }));
    expect(props.onOverride).toHaveBeenCalledWith({
      stage: "building",
      status: "paused",
      mode: "move",
      note: "Redo",
      handover: "Start at the retry loop.",
      expected: { stage: "merged", status: "done", automationHeld: false },
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("names what a move does and falls back to Move only once continuing no longer fits", () => {
    const props = renderFixture("many-files");
    openTaskActions();
    fireEvent.click(screen.getByRole("button", { name: "Move task…" }));
    const dialog = within(screen.getByRole("dialog", { name: "Move task" }));
    const effects = () =>
      within(dialog.getByRole("list", { name: "What happens" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent);
    fireEvent.change(dialog.getByLabelText("Stage"), { target: { value: "validating" } });
    expect(effects()[0]).toBe(
      "fctry holds the task in Validating: no agent starts, no gate runs and nothing moves it on until you resume it.",
    );
    fireEvent.click(dialog.getByRole("radio", { name: "Move and continue" }));
    expect(effects()[0]).toBe("The gate runs in Validating.");
    fireEvent.change(dialog.getByLabelText("Stage"), { target: { value: "reviewing" } });
    expect(effects()[0]).toMatch(/^An agent starts in Reviewing if your agent settings/);
    expect(dialog.getByRole("button", { name: "Move to Reviewing and continue" })).toBeTruthy();

    fireEvent.change(dialog.getByLabelText("Status"), { target: { value: "needs_human" } });
    expect(dialog.getByRole("radio", { name: "Move only" })).toHaveProperty("checked", true);
    expect(dialog.getByRole("status").textContent).toBe(
      "Switched to Move only: A task that needs a human waits for a decision.",
    );
    expect(dialog.getByLabelText("What needs deciding (optional)")).toBeTruthy();
    expect(dialog.queryByLabelText("Handover for the next agent (optional)")).toBeNull();

    fireEvent.change(dialog.getByLabelText("Stage"), { target: { value: "merged" } });
    expect(dialog.getByLabelText("Status")).toHaveProperty("value", "done");
    expect(dialog.getByRole("status").textContent).toBe(
      "Status changed to done: Merged is a final stage.",
    );
    expect(effects()).toContain(
      "Its worktree is removed if it has no uncommitted changes; the branch stays.",
    );
    fireEvent.click(dialog.getByRole("button", { name: "Move to Merged (done)" }));
    expect(props.onOverride).toHaveBeenCalledWith(
      expect.objectContaining({ stage: "merged", status: "done", mode: "move", note: null }),
    );
  });

  it("shows a held stage and resumes it only through the move", () => {
    const task = { ...fixtureTask("many-files"), automation_held: true };
    const props = renderFixture("many-files", { task });
    expect(
      screen.getByText(
        "Automation is held in Building: no agent starts and no gate runs until you resume it.",
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("complementary", { name: "Facts" })).getByText(
        "active, automation held",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume automation…" }));
    const dialog = within(screen.getByRole("dialog", { name: "Resume automation" }));
    expect(dialog.getByRole("radio", { name: "Move and continue" })).toHaveProperty(
      "checked",
      true,
    );
    fireEvent.click(dialog.getByRole("button", { name: "Resume Building" }));
    expect(props.onOverride).toHaveBeenCalledWith({
      stage: "building",
      status: "active",
      mode: "continue",
      note: null,
      handover: null,
      expected: { stage: "building", status: "active", automationHeld: true },
    });
  });

  it("has nothing to resume in a stage that is not held", () => {
    renderFixture("many-files");
    expect(screen.queryByRole("button", { name: "Resume automation…" })).toBeNull();
    openTaskActions();
    fireEvent.click(screen.getByRole("button", { name: "Move task…" }));
    const dialog = within(screen.getByRole("dialog", { name: "Move task" }));
    fireEvent.click(dialog.getByRole("radio", { name: "Move and continue" }));
    expect(dialog.getByRole("button", { name: "Resume Building" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      dialog.getByText(
        "Building is not held, so there is nothing to resume. Choose another stage, or Move only.",
      ),
    ).toBeTruthy();
  });

  it("refuses a move chosen against a state the task has left until the human takes the new one", () => {
    const props = fixtureProps("many-files", {});
    const { rerender } = render(<TaskDetail {...props} />);
    openTaskActions();
    fireEvent.click(screen.getByRole("button", { name: "Move task…" }));
    const dialog = within(screen.getByRole("dialog", { name: "Move task" }));
    fireEvent.change(dialog.getByLabelText("Stage"), { target: { value: "validating" } });
    const confirm = dialog.getByRole("button", { name: "Move to Validating (active)" });
    expect(confirm).toHaveProperty("disabled", false);

    rerender(<TaskDetail {...props} task={{ ...props.task, status: "paused" }} />);
    expect(dialog.getByRole("alert").textContent).toContain(
      `${props.task.id} changed while this dialog was open: it is now in Building (paused).`,
    );
    expect(confirm).toHaveProperty("disabled", true);
    fireEvent.click(dialog.getByRole("button", { name: "Use the new state" }));
    expect(dialog.queryByRole("alert")).toBeNull();
    fireEvent.click(confirm);
    expect(props.onOverride).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: "validating",
        status: "active",
        expected: { stage: "building", status: "paused", automationHeld: false },
      }),
    );
  });

  it("creates a refine task's build task only when the move continues, and only once", () => {
    renderFixture("refine-spec");
    openTaskActions();
    fireEvent.click(screen.getByRole("button", { name: "Move task…" }));
    let dialog = within(screen.getByRole("dialog", { name: "Move task" }));
    fireEvent.change(dialog.getByLabelText("Stage"), { target: { value: "approved" } });
    expect(
      dialog.getByText("No build task is created; Move and continue creates one."),
    ).toBeTruthy();
    fireEvent.click(dialog.getByRole("radio", { name: "Move and continue" }));
    expect(dialog.getByText("A build task is created from the approved spec.")).toBeTruthy();
    expect(dialog.getByRole("button", { name: "Move to Approved and continue" })).toBeTruthy();
    cleanup();

    const task = fixtureTask("refine-spec");
    renderFixture("refine-spec", {
      task: { ...task, children: [{ id: "B-9", title: task.title, area: "build" }] },
    });
    openTaskActions();
    fireEvent.click(screen.getByRole("button", { name: "Move task…" }));
    dialog = within(screen.getByRole("dialog", { name: "Move task" }));
    fireEvent.change(dialog.getByLabelText("Stage"), { target: { value: "approved" } });
    expect(dialog.getByRole("radio", { name: "Move and continue" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(dialog.getByText("Not available: Its build task B-9 already exists.")).toBeTruthy();
    expect(dialog.getByText("Its build task B-9 stays as it is.")).toBeTruthy();
  });

  it("offers only the resolutions that have a stage to go to, named by that stage", () => {
    const blocked = fixtureTask("needs-human");
    renderFixture("needs-human", { task: { ...blocked, stage: "ready" } });
    openTaskActions();
    expect(screen.getByRole("button", { name: "Override and advance to building" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Send back/ })).toBeNull();
    cleanup();

    const process = {
      ...blocked.process,
      transitions: blocked.process.transitions.filter(
        (transition) => !(transition.from === "pr" && transition.to === "merged"),
      ),
    };
    renderFixture("needs-human", { task: { ...blocked, stage: "pr", process } });
    expect(screen.getByRole("button", { name: "Send back to building" })).toBeTruthy();
    openTaskActions();
    expect(screen.queryByRole("button", { name: /Override and advance/ })).toBeNull();
  });

  it("offers Reopen task directly and Move task in the menu on a cancelled task", () => {
    const props = renderFixture("cancelled");
    openTaskActions();
    expect(screen.getByRole("button", { name: "Move task…" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel task" })).toBeNull();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("button", { name: "Move task…" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reopen task" }));
    expect(props.onAction).toHaveBeenCalledWith("reopen", null);
  });

  it("offers Write spec instead of Start agent when the start needs a spec, and opens the editor", () => {
    const props = renderFixture("ready-no-spec", { tab: "spec", onSaveSpec: vi.fn() });
    expect(screen.queryByRole("button", { name: "Start agent" })).toBeNull();
    fireEvent.click(within(header()).getByRole("button", { name: "Write spec" }));
    expect(props.onTabChange).toHaveBeenCalledWith("spec");
    const editor = screen.getByRole("textbox", { name: "Spec" });
    expect(document.activeElement).toBe(editor);
  });

  it("focuses the editor Write spec opens from another tab once the Spec tab shows", () => {
    const props = fixtureProps("ready-no-spec", { tab: "ticket", onSaveSpec: vi.fn() });
    const { container, rerender } = render(<TaskDetail {...props} />);
    fireEvent.click(within(header()).getByRole("button", { name: "Write spec" }));
    expect(props.onTabChange).toHaveBeenCalledWith("spec");
    // Not mounted hidden while the tab change is under way: autoFocus would miss a hidden field.
    expect(container.querySelector("textarea")).toBeNull();
    rerender(<TaskDetail {...props} tab="spec" />);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Spec" }));
  });

  it("starts the inbox of a fix, which needs no spec, with Start", () => {
    const props = renderFixture("fix-inbox");
    expect(screen.queryByRole("button", { name: "Move task…" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    expect(props.onAction).toHaveBeenCalledWith("start", null);
  });

  it("distinguishes stored task feedback from a live message", () => {
    const props = renderFixture("many-files");
    expect(screen.getByRole("button", { name: "Pause task" })).toBeTruthy();
    openTaskActions();
    expect(screen.getByRole("button", { name: "Cancel task" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add task feedback" }));
    const dialog = screen.getByRole("dialog", { name: "Add task feedback" });
    expect(dialog.textContent).toContain("No live message is sent.");
    fireEvent.change(within(dialog).getByLabelText("Feedback"), {
      target: { value: "Keep the old signature." },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add task feedback" }));
    expect(props.onAction).toHaveBeenCalledWith("note", "Keep the old signature.");
  });

  it("keeps activity notes local and prevents a draft from turning into a PR return", () => {
    const props = fixtureProps("ready", {});
    const view = render(<TaskDetail {...props} />);
    openTaskActions();
    fireEvent.click(screen.getByRole("button", { name: "Add activity note" }));
    const dialog = screen.getByRole("dialog", { name: "Add activity note" });
    expect(dialog.textContent).toContain("No message goes to the agent.");
    fireEvent.change(within(dialog).getByLabelText("Note"), { target: { value: "For later." } });
    view.rerender(<TaskDetail {...props} task={{ ...props.task, stage: "pr" }} />);
    expect(dialog.textContent).toContain("The task changed.");
    expect(within(dialog).getByDisplayValue("For later.")).toBeTruthy();
    expect(
      within(dialog)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Close"]);
    expect(props.onAction).not.toHaveBeenCalled();
  });

  it("explains the PR return only where feedback triggers a transition", () => {
    const task = { ...fixtureTask("many-files"), stage: "pr" };
    expect(actionLabel("note", task)).toBe("Return to building with feedback");
    expect(promptOf("note", task)?.sentence).toContain("move the task back to building");
    expect(promptOf("note", task)?.sentence).toContain("no pull request comment");
    expect(actionLabel("note", { ...task, automation_held: true })).toBe("Add task feedback");
    expect(actionLabel("note", { ...task, status: "paused" })).toBe("Add task feedback");
    expect(actionLabel("note", { ...task, process: { ...task.process, transitions: [] } })).toBe(
      "Add task feedback",
    );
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

  it("keeps historical round numbers when the current limit is lower", () => {
    const { data } = fixtureProps("needs-human", {});
    if (!data.review) throw new Error("Missing review");
    renderFixture("needs-human", {
      tab: "review",
      data: { ...data, review: { ...data.review, maxRounds: 2 } },
    });
    expect(screen.getByRole("heading", { name: "Round 3" })).toBeTruthy();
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
    expect(within(header()).getByRole("button", { name: "Mark as merged" })).toBeTruthy();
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
    const { task } = fixtureProps("refine-question", {});
    renderFixture("refine-question", { task: { ...task, hasDecisions: true }, onAnswerDecision });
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

  it("adds Decisions to a build with a question and keeps the answer on the task", async () => {
    const onAnswerDecision = vi.fn(() => Promise.resolve());
    const props = fixtureProps("ready", { onAnswerDecision });
    const { task, data } = props;
    const question = {
      id: "q4",
      taskId: task.id,
      kind: "decision" as const,
      question: "How many retries?",
      recommended: null,
      answer: null,
      ref: null,
      createdAt: task.created_at,
      answeredAt: null,
    };
    const open: TaskDetailData = {
      ...task,
      hasDecisions: true,
      attention: {
        source: "awaiting_human",
        reason: "1 question waits for your answer",
        tab: "decisions",
      },
    };
    const { rerender } = render(<TaskDetail {...props} />);
    expect(screen.queryByRole("tab", { name: "Decisions" })).toBeNull();
    rerender(<TaskDetail {...props} task={open} data={{ ...data, decisions: [question] }} />);
    expect(screen.getByRole("tab", { name: "Decisions" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(task.process.detailTabs).not.toContain("decisions");
    expect(screen.getByText(question.question)).toBeTruthy();
    expect(screen.queryByText(/refine interview/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    expect(await screen.findByText("Write an answer before submitting.")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "  Two retries.  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    expect(onAnswerDecision).toHaveBeenCalledWith(question.id, "Two retries.");
    const answered = { ...question, answer: "Two retries.", answeredAt: task.updated_at };
    rerender(
      <TaskDetail
        {...props}
        task={{ ...open, attention: null }}
        tab="decisions"
        data={{ ...data, decisions: [answered] }}
      />,
    );
    expect(screen.getByText("Two retries.")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Your answer" })).toBeNull();
  });

  it("keeps the selected plugin tab when a question arrives and links to the answer form", () => {
    const props = fixtureProps("ready", {
      tab: "features",
      tabRenderers: { features: { label: "Features", render: () => "Feature map" } },
    });
    const { task } = props;
    const { rerender } = render(<TaskDetail {...props} />);
    rerender(
      <TaskDetail
        {...props}
        task={{
          ...task,
          hasDecisions: true,
          attention: {
            source: "awaiting_human",
            reason: "1 question waits for your answer",
            tab: "decisions",
          },
        }}
      />,
    );
    expect(screen.getByRole("tabpanel").textContent).toBe("Feature map");
    expect(
      screen
        .getAllByRole("tab")
        .slice(0, 2)
        .map((tab) => tab.textContent),
    ).toEqual(["Ticket", "Decisions"]);
    fireEvent.click(screen.getByRole("button", { name: "View questions" }));
    expect(props.onTabChange).toHaveBeenCalledWith("decisions");
  });
});

describe("the spec editor", () => {
  function openEditor(id: string, onSaveSpec: SaveSpec) {
    renderFixture(id, { tab: "spec", onSaveSpec });
    fireEvent.click(screen.getByRole("button", { name: "Edit spec" }));
    return screen.getByRole("textbox", { name: "Spec" });
  }

  it("keeps a draft and its original base across tabs, blocking approval until discarded", async () => {
    const save = Promise.withResolvers<undefined>();
    const onSaveSpec = vi.fn(() => save.promise);
    const props = fixtureProps("refine-spec", { tab: "spec", onSaveSpec });
    const spec = props.data.spec;
    if (spec === undefined) throw new Error("no spec fixture");
    const { rerender } = render(<TaskDetail {...props} />);
    const approve = screen.getByRole("button", { name: "Approve spec" });
    fireEvent.click(screen.getByRole("button", { name: "Edit spec" }));
    expect(approve).toHaveProperty("disabled", true);
    const draft = "## Goal\nKeep my changes.";
    fireEvent.change(screen.getByRole("textbox", { name: "Spec" }), { target: { value: draft } });
    fireEvent.click(screen.getByRole("tab", { name: "Ticket" }));
    expect(props.onTabChange).toHaveBeenCalledWith("ticket");
    rerender(<TaskDetail {...props} tab="ticket" />);
    expect(screen.queryByRole("textbox", { name: "Spec" })).toBeNull();
    fireEvent.click(approve);
    expect(props.onAction).not.toHaveBeenCalled();
    expect(screen.getByText(/Save or discard your changes in Spec/)).toBeTruthy();

    const newer = { ...spec, markdown: "## Goal\nNewer", hash: "b".repeat(64) };
    rerender(<TaskDetail {...props} data={{ ...props.data, spec: newer }} />);
    const input = screen.getByRole("textbox", { name: "Spec" });
    expect(input).toHaveProperty("value", draft);
    fireEvent.click(screen.getByRole("button", { name: "Save spec" }));
    expect(onSaveSpec).toHaveBeenCalledWith(draft, null, spec.hash);
    expect(input).toHaveProperty("readOnly", true);
    const discard = screen.getByRole("button", { name: "Discard changes" });
    expect(discard).toHaveProperty("disabled", true);
    fireEvent.click(discard);
    fireEvent.click(approve);
    expect(props.onAction).not.toHaveBeenCalled();

    save.reject(new Error("Save failed."));
    expect(await screen.findByText("Save failed.")).toBeTruthy();
    expect(approve).toHaveProperty("disabled", true);
    fireEvent.click(discard);
    fireEvent.click(approve);
    expect(props.onAction).toHaveBeenCalledWith("approve-spec", null);
  });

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
    const props = fixtureProps("refine-spec", { tab: "spec", onSaveSpec });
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
