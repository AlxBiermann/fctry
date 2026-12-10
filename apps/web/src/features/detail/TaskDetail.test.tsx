import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DETAIL_FIXTURES, FIXTURE_NOW } from "./fixtures.ts";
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
    expect(alert.previousElementSibling?.getAttribute("role")).toBe("status");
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

  it("renders the HTML of a pull request description without scripts, handlers or script links", () => {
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
    expect(within(panel).getByText("Release notes").tagName).toBe("SUMMARY");
    expect(within(panel).getByRole("heading", { name: "v5.2.0" })).toBeTruthy();
    expect(within(panel).getByText("watch mode")).toBeTruthy();
    expect(panel.querySelector("img")?.getAttribute("src")).toBe("https://example.com/badge.svg");
    expect(panel.innerHTML).not.toContain("alert");
    expect(panel.querySelector("script")).toBeNull();
  });
});
