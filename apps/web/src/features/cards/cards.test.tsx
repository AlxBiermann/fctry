import { cardSchema, type Card } from "@fctry/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CARD_FIXTURES, FIXTURE_NOW, ago, makeCard } from "./fixtures.ts";
import { formatDuration, truncate } from "./format.ts";
import { rendererFor } from "./renderers.ts";
import { GenericCard } from "./templates.tsx";
import type { OnCardAction } from "./types.ts";
import { updateTitle, updateVersions } from "./update.ts";

afterEach(cleanup);

const STAGE_TITLES: Readonly<Record<string, string>> = {
  ready: "Ready",
  building: "Building",
  validating: "Validating",
  reviewing: "Reviewing",
  pr: "PR",
  merged: "Merged",
  inbox: "Inbox",
  grilling: "Grilling",
  spec: "Spec",
};

function show(
  card: Card,
  options: { showProject?: boolean; onAction?: OnCardAction; copyPrompt?: boolean } = {},
) {
  const Renderer = rendererFor(card.card);
  return render(
    <Renderer
      card={card}
      stage={{ id: card.stage, title: STAGE_TITLES[card.stage] ?? card.stage }}
      area="build"
      showProject={options.showProject ?? false}
      now={FIXTURE_NOW}
      onAction={options.onAction}
      copyPrompt={options.copyPrompt}
    />,
  );
}

function text(container: HTMLElement): string {
  return container.textContent.replace(/\s+/g, " ");
}

/** The dependency update of the fixtures with its pull request changed by `pr`. */
function bumpWith(pr: Partial<NonNullable<Card["pr"]>>, change: Partial<Card> = {}): Card {
  const card: Card = CARD_FIXTURES.bump;
  if (card.pr === null) throw new Error("the bump fixture has a pull request");
  return { ...card, ...change, pr: { ...card.pr, ...pr } };
}

/** What the host reports once nothing holds a pull request back. */
const CLEAR = { checks: [{ name: "test", state: "passing" as const }], mergeable: true };

function openMenu(id: string): void {
  fireEvent.click(screen.getByRole("button", { name: `More actions for ${id}` }));
}

function buttonNames(): string[] {
  return screen.queryAllByRole("button").map((button) => button.textContent);
}

describe("card fixtures", () => {
  it.each(Object.entries(CARD_FIXTURES))("%s parses with cardSchema", (_name, card) => {
    expect(cardSchema.parse(card)).toEqual(card);
  });
});

describe("card templates", () => {
  it("ready: criteria and Start agent", () => {
    const onAction = vi.fn<OnCardAction>();
    const { container } = show(CARD_FIXTURES.ready, { onAction });
    expect(text(container)).toContain("3 proof criteria");
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    expect(onAction).toHaveBeenCalledWith("B-21", { type: "start", stage: "ready" });
  });

  it("ready: a single criterion is singular and an escalated task offers no start", () => {
    const card = makeCard({
      ...CARD_FIXTURES.ready,
      status: "needs_human",
      spec: { goal: null, criteria: 1, scopeGlobs: 1, valid: true, frozen: true },
    });
    const { container } = show(card);
    expect(text(container)).toContain("1 proof criterion");
    expect(text(container)).toContain("Needs you");
    expect(screen.queryByRole("button", { name: "Start agent" })).toBeNull();
  });

  it("offers an answer for T3 questions and a link for T3 approvals", () => {
    for (const approval of [true, false]) {
      const agent: NonNullable<Card["agent"]> = {
        label: "Worker",
        harness: "t3",
        state: "blocked",
        herdrName: null,
        runId: "run-1",
        run: { role: "worker", runtime: "t3", approval },
      };
      show({
        ...CARD_FIXTURES.working,
        agent,
        attention: {
          source: "blocked",
          reason: approval ? "Approval requested in T3 Code" : "Which page?",
        },
      });
      expect(
        screen
          .getByRole("link", { name: approval ? /Open in Agents/ : /Answer in Agents/ })
          .getAttribute("href"),
      ).toBe("/agents?run=run-1&project=aletha");
      cleanup();
    }
  });

  it("shows a first-prompt approval instead of a duplicate start or raw command", () => {
    const agent: NonNullable<Card["agent"]> = {
      label: "Worker",
      harness: "claude-agent-acp",
      state: "blocked",
      herdrName: null,
      runId: "run-1",
      run: { role: "worker", runtime: "acp", approval: true },
    };
    const attention = { source: "blocked", reason: "Approval requested: Run tests" } as const;
    for (const card of [CARD_FIXTURES.ready, CARD_FIXTURES.bump]) {
      show({ ...card, agent, attention }, { copyPrompt: true });
      expect(screen.getByText(attention.reason)).toBeTruthy();
      expect(screen.getByRole("link", { name: /Answer in Agents/ }).getAttribute("href")).toBe(
        "/agents?run=run-1&project=aletha",
      );
      expect(screen.queryByRole("button", { name: /Start agent|Copy prompt/ })).toBeNull();
      const menu = screen.queryByRole("button", { name: /^More actions/ });
      if (menu !== null) fireEvent.click(menu);
      expect(buttonNames()).not.toContain("Copy prompt");
      cleanup();
    }
    show({ ...CARD_FIXTURES.working, agent, attention });
    expect(screen.getByText("Worker on ACP")).toBeTruthy();
    expect(screen.queryByText(/claude-agent-acp/)).toBeNull();
  });

  it.each([
    ["working", "starting", "Starting"],
    ["working", undefined, "Working"],
    ["working", "pausing", "Writing handover"],
    ["idle", undefined, "Idle"],
    ["unknown", undefined, "State unknown"],
    ["blocked", undefined, "Blocked"],
  ] as const)("links %s (%s) and its own age separately from the task", (state, phase, word) => {
    const card = CARD_FIXTURES.working;
    show({
      ...card,
      agent: {
        label: "Worker",
        harness: "acp",
        state,
        herdrName: null,
        runId: "session/42",
        run: { role: "worker", runtime: "acp", approval: false, phase, since: ago(7) },
      },
    });
    const link = screen.getByRole("link", { name: /Open in Agents/ });
    expect(link.getAttribute("href")).toBe("/agents?run=session%2F42&project=aletha");
    expect(link.textContent).toContain(word);
    expect(link.textContent).toContain("7 min");
    expect(screen.getByRole("link", { name: card.title }).getAttribute("href")).toBe("/build/B-17");
    expect(screen.getByText("41 min in Building")).toBeTruthy();
  });

  it("links an independent session to its timeline, never to the last managed agent", () => {
    const agent = {
      label: "Previous launch",
      harness: "acp",
      run: { role: "reviewer", runtime: "acp", approval: false },
      state: null,
      herdrName: null,
    } as const;
    show({ ...CARD_FIXTURES.working, agent });
    const link = screen.getByRole("link", { name: /Session attached.*View activity/ });
    expect(link.getAttribute("href")).toBe("/build/B-17?tab=activity");
    expect(screen.queryByText("Reviewer on ACP")).toBeNull();
    cleanup();
    show({ ...CARD_FIXTURES.working, agent, agentAttached: false });
    expect(screen.queryByRole("link", { name: /View activity|Open in Agents/ })).toBeNull();
  });

  it("working: agent, time in stage, diff without its empty side, and fix round", () => {
    const { container } = show(CARD_FIXTURES.working);
    const content = text(container);
    expect(content).toContain("claude, claude-code");
    expect(content).toContain("41 min in Building");
    expect(content).toContain("+120 −14 in 6 files");
    expect(content).toContain("Fix round 1 of 2");
    cleanup();
    const added = { ...CARD_FIXTURES.working, diff: { added: 9, removed: 0, files: 1 } };
    expect(text(show(added).container)).toContain("+9 in 1 file");
  });

  it("working: omits an empty diff and keeps a changed file with no line edits", () => {
    const card = { ...CARD_FIXTURES.working, fixRound: 0 };
    const { container } = show({ ...card, diff: { added: 0, removed: 0, files: 0 } });
    expect(text(container)).not.toContain("Fix round");
    expect(text(container)).not.toContain("0 files");
    cleanup();
    show({ ...card, diff: { added: 0, removed: 0, files: 1 } });
    expect(screen.getByText("1 file changed")).toBeTruthy();
  });

  it("working: names the agent once when label and harness are equal", () => {
    const agent = {
      label: "claude",
      harness: "claude",
      state: "working",
      herdrName: null,
    } as const;
    const { container } = show({ ...CARD_FIXTURES.working, agent });
    expect(screen.getByText("claude")).toBeTruthy();
    expect(text(container)).not.toContain("claude, claude");
  });

  it("gates: lamp strip, the failed check by name, proofs and the running check in mono", () => {
    const { container } = show(CARD_FIXTURES.gates);
    expect(screen.getByRole("list", { name: "Gate checks of B-15" }).children).toHaveLength(4);
    expect(text(container)).toContain("2 of 3 proofs");
    expect(screen.getByText("lint", { selector: ".mono" }).parentElement?.textContent).toBe(
      "lint failed",
    );
    const running = screen.getByText("test", { selector: ".mono" });
    expect(running.parentElement?.textContent).toBe("Running test");
  });

  it("gates: ok lamps turn green only on a green gate", () => {
    const red = show(CARD_FIXTURES.gates);
    expect(red.container.querySelector("[data-green]")).toBeNull();
    cleanup();
    const green = show(CARD_FIXTURES.gatesGreen);
    expect(green.container.querySelectorAll("[data-green]")).toHaveLength(4);
  });

  it("findings: only the severities found, what is still open, and the round", () => {
    show(CARD_FIXTURES.findings);
    expect(screen.getByText("1 blocker, 2 major, 1 nit")).toBeTruthy();
    expect(screen.getByText("1 open, round 2 of 3")).toBeTruthy();
    cleanup();
    const counts = { blocker: 0, major: 0, minor: 0, nit: 0 };
    show({
      ...CARD_FIXTURES.findings,
      review: { round: 1, maxRounds: 3, counts, answered: 0, total: 0 },
    });
    expect(screen.getByText("No findings")).toBeTruthy();
    expect(screen.getByText("Round 1 of 3")).toBeTruthy();
  });

  it("pr: number in mono, CI word, comments to address", () => {
    const { container } = show(CARD_FIXTURES.pr);
    expect(screen.getByText("#413").className).toContain("mono");
    expect(text(container)).toContain("Checks failing");
    expect(text(container)).toContain("2 comments to address");
    cleanup();
    const passing = show(CARD_FIXTURES.prPassing);
    expect(text(passing.container)).toContain("Checks passing");
    expect(text(passing.container)).not.toContain("to address");
  });

  it("pr: offers the plugin actions of its stage", () => {
    const onAction = vi.fn<OnCardAction>();
    show({ ...CARD_FIXTURES.pr, actions: CARD_FIXTURES.bump.actions }, { onAction });
    fireEvent.click(screen.getByRole("button", { name: "Approve and merge" }));
    expect(onAction).toHaveBeenCalledWith("B-9", {
      type: "plugin",
      plugin: "core",
      action: "approve-merge",
      confirm: true,
    });
  });

  it("names a priority only when it is not the default", () => {
    show(CARD_FIXTURES.ready);
    expect(screen.queryByText(/^Priority/)).toBeNull();
    cleanup();
    show({ ...CARD_FIXTURES.ready, priority: 1 });
    expect(screen.getByText("Priority 1")).toBeTruthy();
  });

  it("done: a single row with the terminal verb and lead time", () => {
    const { container } = show(CARD_FIXTURES.done);
    expect(container.querySelector("h3")).toBeNull();
    expect(text(container)).toContain("merged 3 h ago");
    expect(text(container)).toContain("26 h lead");
  });

  it("ticket: source and the first 120 characters of the body", () => {
    const { container } = show(CARD_FIXTURES.ticket);
    const body = CARD_FIXTURES.ticket.ticket?.body ?? "";
    expect(screen.getByText("github:acme/aletha#88").className).toContain("mono");
    expect(text(container)).toContain(`${body.slice(0, 120).trimEnd()}…`);
    expect(text(container)).not.toContain(body.slice(0, 121));
  });

  it("ticket: a review task shows its pull request number, title and author", () => {
    const card = makeCard({
      id: "R-5",
      title: "Add the poll interval",
      process: "core/review",
      stage: "inbox",
      card: "ticket",
      reviewPr: {
        number: 421,
        url: "https://example.com/pr/421",
        title: "Add the poll interval setting",
        author: "octocat",
      },
    });
    const { container } = show(card);
    expect(screen.getByRole("link", { name: "#421" }).className).toContain("mono");
    expect(text(container)).toContain("Add the poll interval setting");
    expect(text(container)).toContain("by octocat");
    expect(screen.queryByText("No ticket.")).toBeNull();
  });

  it("ticket: a pull request title the card title already holds is not repeated", () => {
    const card = makeCard({
      id: "R-41",
      title: "Review #41 Cart totals with discounts",
      process: "core/review",
      stage: "inbox",
      card: "ticket",
      reviewPr: {
        number: 41,
        url: "https://example.com/pr/41",
        title: "Cart totals with discounts",
        author: "octocat",
      },
    });
    show(card);
    expect(screen.getByRole("link", { name: "#41" }).getAttribute("href")).toBe(
      "https://example.com/pr/41",
    );
    expect(screen.getAllByText(/Cart totals with discounts/)).toHaveLength(1);
  });

  it("grill: decisions, terms and ADRs with the agent", () => {
    const { container } = show(CARD_FIXTURES.grill);
    expect(text(container)).toContain("7 decisions, 2 terms, 1 ADR");
    expect(text(container)).toContain("claude");
    cleanup();
    show({ ...CARD_FIXTURES.grill, decisions: { decisions: 1, terms: 0, adrs: 0 } });
    expect(screen.getByText("1 decision")).toBeTruthy();
  });

  it("spec: goal, criteria and Review spec", () => {
    const onAction = vi.fn<OnCardAction>();
    const { container } = show(CARD_FIXTURES.spec, { onAction });
    expect(text(container)).toContain("3 proof criteria");
    expect(text(container)).toContain("Show lead time, first-pass review rate");
    fireEvent.click(screen.getByRole("button", { name: "Review spec" }));
    expect(onAction).toHaveBeenCalledWith("F-2", { type: "review-spec" });
  });

  it("bump: the package as title, versions, the pull request, and the merge first once it is ready", () => {
    const onAction = vi.fn<OnCardAction>();
    const card = bumpWith(CLEAR);
    show(card, { onAction });
    expect(screen.getByText("vitest")).toBeTruthy();
    expect(screen.getByRole("link", { name: card.title }).getAttribute("href")).toBe("/build/M-7");
    expect(screen.getByText("5.1.0 to 5.2.0, minor")).toBeTruthy();
    expect(screen.getByRole("link", { name: "#77" }).getAttribute("href")).toBe(card.pr?.url);
    expect(screen.getByText("Ready to merge")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start agent" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Approve and merge" }));
    expect(onAction).toHaveBeenCalledWith("M-7", {
      type: "plugin",
      plugin: "core",
      action: "approve-merge",
      confirm: true,
    });
    openMenu("M-7");
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    expect(onAction).toHaveBeenLastCalledWith("M-7", { type: "start", stage: "inbox" });
  });

  it("bump: Start agent comes first while anything holds the update back", () => {
    const { container } = show(CARD_FIXTURES.bump);
    expect(text(container)).not.toContain("Ready to merge");
    expect(text(container)).toContain("Checks passing");
    expect(text(container)).toContain("No CI steps reported");
    expect(buttonNames()[0]).toBe("Start agent");
    expect(screen.queryByRole("button", { name: "Approve and merge" })).toBeNull();
    openMenu("M-7");
    expect(screen.getByRole("button", { name: "Approve and merge" })).toBeTruthy();
  });

  it("maintain: open feedback holds the merge back, though every check passes", () => {
    const { container } = show(bumpWith(CLEAR, { stage: "ready", card: "pr", openFeedback: 1 }));
    expect(text(container)).toContain("1 comment to address");
    expect(text(container)).not.toMatch(/Ready to merge|Checks passing/);
  });

  it("bump: package and versions when the title does not name them", () => {
    show({ ...CARD_FIXTURES.bump, title: "Update the test runner" });
    expect(screen.getByRole("link", { name: "Update the test runner" })).toBeTruthy();
    expect(screen.getByText("vitest").className).toContain("mono");
    expect(screen.getByText("5.1.0 to 5.2.0, minor")).toBeTruthy();
  });

  it("bump: one lamp per CI step, the steps not passing named, merge conflicts and staleness", () => {
    const { container } = show({
      ...CARD_FIXTURES.bump,
      pr: {
        number: 77,
        url: "https://github.com/acme/aletha/pull/77",
        state: "open",
        comments: null,
        ci: "failing",
        checks: [
          { name: "lint", state: "passing" },
          { name: "test", state: "failing" },
          { name: "e2e", state: "pending" },
        ],
        conflicts: true,
        behind: 3,
      },
    });
    const content = text(container);
    expect(screen.getByRole("list", { name: "CI steps of M-7" }).children).toHaveLength(3);
    expect(content).toContain("test failing, e2e pending");
    expect(content).toContain("Merge conflicts");
    expect(content).toContain("3 commits behind its base");
  });

  it("bump: a pending step is not called passing, whatever the whole reports", () => {
    const { container } = show(
      bumpWith({
        checks: [
          { name: "build", state: "passing" },
          { name: "e2e", state: "pending" },
        ],
      }),
    );
    expect(text(container)).toContain("e2e pending");
    expect(text(container)).not.toContain("Checks passing");
    expect(container.querySelector("[data-green]")).toBeNull();
  });
});

describe("update titles", () => {
  const update = { package: "vitest", from: "5.1.0", to: "5.2.0", semver: "minor" } as const;

  it("cuts only a title that spells out the update, and keeps what follows it", () => {
    const titles: [string, string | null][] = [
      ["Bump vitest from 5.1.0 to 5.2.0", "vitest"],
      ["build(deps-dev): bump vitest from 5.1.0 to 5.2.0 in /apps/web", "vitest in /apps/web"],
      ["Bump vitest from 5.1.0 to 5.2.0-beta.1", null],
      ["Bump vitest from 5.0.0 to 5.2.0", null],
      ["Upgrade vitest to 5.2.0 and migrate the config", null],
    ];
    for (const [title, short] of titles) expect(updateTitle(title, update)).toBe(short);
    const bundle = { package: "dev group", from: "", to: "", semver: "unknown" } as const;
    expect(updateTitle("Bump dev group from  to ", bundle)).toBeNull();
  });

  it("leaves out versions and a bump nobody recorded", () => {
    expect(updateVersions(update)).toBe("5.1.0 to 5.2.0, minor");
    expect(updateVersions({ ...update, semver: "unknown" })).toBe("5.1.0 to 5.2.0");
    expect(updateVersions({ ...update, from: "", to: "", semver: "unknown" })).toBe("");
  });
});

describe("card foot and id line", () => {
  it("paused: age, the handover and Resume agent", () => {
    const onAction = vi.fn<OnCardAction>();
    const { container } = show(CARD_FIXTURES.paused, { onAction });
    const summary = CARD_FIXTURES.paused.paused?.summary ?? "";
    expect(screen.getByText("Paused 2 h")).toBeTruthy();
    expect(text(container)).toContain(summary);
    expect(text(container)).not.toContain("in Building");
    fireEvent.click(screen.getByRole("button", { name: "Resume agent" }));
    // The stage it was seen paused in travels with it: a task continued or moved since is refused.
    expect(onAction).toHaveBeenCalledWith("B-18", {
      type: "continue",
      paused: true,
      stage: "building",
    });
  });

  it("a card under Needs you gets the hold bar without repeating the reason", () => {
    const { container } = show(CARD_FIXTURES.escalated);
    expect(container.querySelector("article")?.hasAttribute("data-attention")).toBe(true);
    expect(text(container)).not.toContain("Review still requests changes");
    cleanup();
    const spec = show(CARD_FIXTURES.spec);
    expect(spec.container.querySelector("article")?.hasAttribute("data-attention")).toBe(true);
    cleanup();
    const working = show(CARD_FIXTURES.working);
    expect(working.container.querySelector("article")?.hasAttribute("data-attention")).toBe(false);
  });

  it("blocked agent: waiting for input", () => {
    show(CARD_FIXTURES.blocked);
    expect(screen.getByText("Agent is waiting for input")).toBeTruthy();
  });

  it("stale: no agent attached and Resume agent", () => {
    const onAction = vi.fn<OnCardAction>();
    show(CARD_FIXTURES.stale, { onAction });
    expect(screen.getByText("No agent")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume agent" }));
    expect(onAction).toHaveBeenCalledWith("B-20", {
      type: "continue",
      paused: false,
      stage: "building",
    });
  });

  it("with herdr on, the menu beside Start agent and Resume agent has Copy prompt for their launcher", () => {
    const onAction = vi.fn<OnCardAction>();
    show(CARD_FIXTURES.ready, { onAction, copyPrompt: true });
    openMenu("B-21");
    fireEvent.click(screen.getByRole("button", { name: "Copy prompt" }));
    expect(onAction).toHaveBeenCalledWith("B-21", { type: "copy-prompt", launcher: "start" });
    cleanup();
    show(CARD_FIXTURES.stale, { onAction, copyPrompt: true });
    openMenu("B-20");
    fireEvent.click(screen.getByRole("button", { name: "Copy prompt" }));
    expect(onAction).toHaveBeenLastCalledWith("B-20", {
      type: "copy-prompt",
      launcher: "continue",
    });
    cleanup();
    show(CARD_FIXTURES.ready, { onAction });
    expect(screen.queryByRole("button", { name: /^More actions/ })).toBeNull();
  });

  it("a card with a working agent says only that in its foot", () => {
    const { container } = show(CARD_FIXTURES.working);
    expect(text(container)).not.toMatch(/Paused|waiting for input|No agent|Needs you/);
    expect(buttonNames()).toEqual([]);
  });

  it("shows the project name only when all projects are selected", () => {
    show(CARD_FIXTURES.gatesGreen);
    expect(screen.queryByText("fctry")).toBeNull();
    cleanup();
    show(CARD_FIXTURES.gatesGreen, { showProject: true });
    expect(screen.getByText("fctry")).toBeTruthy();
  });

  it("the title links to the detail page", () => {
    show(CARD_FIXTURES.working);
    expect(
      screen.getByRole("link", { name: CARD_FIXTURES.working.title }).getAttribute("href"),
    ).toBe("/build/B-17");
  });
});

describe("generic fallback", () => {
  it("renders an unknown (plugin) card id with the shared anatomy", () => {
    const card = makeCard({
      id: "I-2",
      title: "Advisory for lodash",
      process: "dependabot/security",
      stage: "proposed",
      card: "dependabot-advisory",
    });
    expect(rendererFor(card.card)).toBe(GenericCard);
    show(card);
    expect(screen.getByText("I-2")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Advisory for lodash" })).toBeTruthy();
  });
});

describe("format", () => {
  it("states durations in minutes, hours and days", () => {
    expect(formatDuration(10_000)).toBe("1 min");
    expect(formatDuration(59 * 60_000)).toBe("59 min");
    expect(formatDuration(47 * 3_600_000)).toBe("47 h");
    expect(formatDuration(49 * 3_600_000)).toBe("2 d");
  });

  it("truncates with an ellipsis only when cut", () => {
    expect(truncate("short", 120)).toBe("short");
    expect(truncate("a b\n c", 120)).toBe("a b c");
    expect(truncate("abcdef", 3)).toBe("abc…");
  });
});
