import type { Board, Card } from "@fctry/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_NOW, makeCard } from "../cards/fixtures.ts";
import { mergeHold, type OnCardAction } from "../cards/index.ts";
import { AreaBoard } from "./AreaBoard.tsx";
import {
  BUILD_BOARD_FIXTURE,
  MAINTAIN_BOARD_FIXTURE,
  MAINTAIN_CANCELLED_FIXTURE,
} from "./fixtures.ts";
import { groupByDependency } from "./maintain.ts";

afterEach(cleanup);

/** An update in the inbox that can be merged as it is; `change` breaks one fact. */
function mergeable(change: Partial<Card> = {}, pr: Partial<NonNullable<Card["pr"]>> = {}): Card {
  return makeCard({
    id: "M-1",
    title: "Bump vitest from 5.1.0 to 5.2.0",
    process: "core/maintain",
    stage: "inbox",
    card: "bump",
    update: { ecosystem: "npm", package: "vitest", from: "5.1.0", to: "5.2.0", semver: "minor" },
    pr: {
      number: 1,
      url: "https://github.com/acme/aletha/pull/1",
      state: "open",
      ci: "passing",
      comments: null,
      checks: [{ name: "test", state: "passing" }],
      conflicts: false,
      behind: 0,
      mergeable: true,
      ...pr,
    },
    ...change,
  });
}

/** A card from before the host reported mergeability: everything else passes. */
function unreported(): Card {
  const card = mergeable();
  if (card.pr === null) return card;
  const pr = { ...card.pr };
  delete pr.mergeable;
  return { ...card, pr };
}

/** The task ids of the cards inside `element`, in order. */
function cardIds(element: HTMLElement): string[] {
  return within(element)
    .queryAllByRole("article")
    .map((card) => card.querySelector(".mono")?.textContent ?? "");
}

function column(name: string): HTMLElement {
  return screen.getByRole("region", { name: new RegExp(`^${name} \\d+$`) });
}

function group(name: string): HTMLElement {
  return screen.getByRole("region", { name: new RegExp(`^${name} \\d+ updates?$`) });
}

describe("mergeHold", () => {
  it("lets through only an update every fact says can be merged", () => {
    expect(mergeHold(mergeable())).toBeNull();
    expect(mergeHold(mergeable({ stage: "ready", card: "pr" }))).toBeNull();
    expect(
      mergeHold(
        mergeable({
          stage: "ready",
          card: "pr",
          attention: { source: "awaiting_human", reason: "Ready to merge", mergePrompt: true },
        }),
      ),
    ).toBeNull();
  });

  it("names what holds an update back, unknown facts included", () => {
    const holds: [Card, string][] = [
      [unreported(), "Mergeability not reported"],
      ...["inbox", "ready"].map((stage): [Card, string] => [
        mergeable({
          stage,
          attention: { source: "awaiting_human", reason: "1 question waits for your answer" },
        }),
        "1 question waits for your answer",
      ]),
      [mergeable({}, { mergeable: false }), "Mergeability not confirmed"],
      [mergeable({}, { checks: [] }), "No CI steps reported"],
      [
        mergeable({
          gate: {
            runId: "g1",
            green: false,
            failed: ["test"],
            running: null,
            lamps: [],
            finishedAt: new Date(FIXTURE_NOW).toISOString(),
          },
        }),
        "Local gate failed",
      ],
      [
        mergeable({
          gate: {
            runId: "g2",
            green: null,
            failed: [],
            running: "lint",
            lamps: [],
            finishedAt: null,
          },
        }),
        "Local gate pending",
      ],
      [mergeable({}, { conflicts: true }), "Merge conflicts"],
      [mergeable({}, { behind: 2 }), "2 commits behind its base"],
      [mergeable({}, { ci: "pending" }), "Checks pending"],
      [mergeable({}, { ci: "unknown" }), "Checks unknown"],
      [mergeable({}, { checks: [{ name: "e2e", state: "failing" }] }), "e2e failing"],
      [mergeable({}, { state: "closed" }), "Pull request closed"],
      [mergeable({}, { comments: 1 }), "1 comment to address"],
      [mergeable({ openFeedback: 2 }), "2 comments to address"],
      [mergeable({ pr: null }), "No pull request reported"],
      [mergeable({ stage: "working", card: "working" }), "In working"],
      [mergeable({ status: "paused" }), "Paused"],
      [mergeable({ status: "cancelled" }), "Cancelled"],
      [mergeable({ status: "done", stage: "merged" }), "Finished"],
      [
        mergeable({ status: "needs_human", needsHumanReason: "Changelog breaks refinements" }),
        "Changelog breaks refinements",
      ],
      [mergeable({ stale: true }), "No agent attached"],
      [
        mergeable({
          agent: { label: "claude", harness: "claude-code", state: "blocked", herdrName: null },
        }),
        "Agent is waiting for input",
      ],
    ];
    for (const [card, hold] of holds) expect(mergeHold(card)).toBe(hold);
    expect(mergeHold(mergeable({ stage: "validating", card: "gates" }), "Validating")).toBe(
      "In Validating",
    );
  });
});

describe("groupByDependency", () => {
  it("does not mistake bundles or a case-sensitive module name for a shared dependency", () => {
    const bundle = {
      ecosystem: "npm",
      package: "dev group",
      from: "",
      to: "",
      semver: "unknown",
    } as const;
    const module = {
      ecosystem: "gomod",
      package: "example.com/A",
      from: "1.0",
      to: "2.0",
      semver: "major",
    } as const;
    const groups = groupByDependency([
      mergeable({ id: "M-1", update: bundle }),
      mergeable({ id: "M-2", projectId: "other", update: bundle }),
      mergeable({ id: "M-3", update: module }),
      mergeable({ id: "M-4", update: { ...module, package: "example.com/a" } }),
    ]);
    expect(groups.map((group) => group.package)).toEqual(
      expect.arrayContaining(["example.com/A", "example.com/a", null]),
    );
    expect(groups.at(-1)).toMatchObject({ package: null, targets: [], semver: null });
  });

  it("groups by ecosystem and package across projects, stages and versions", () => {
    const cards = [
      mergeable({ id: "M-1", projectId: "fctry", projectName: "fctry" }),
      mergeable({
        id: "M-2",
        stage: "working",
        update: {
          ecosystem: "npm",
          package: "Vitest",
          from: "5.0.0",
          to: "5.3.0",
          semver: "minor",
        },
      }),
      mergeable({
        id: "M-3",
        update: {
          ecosystem: "pip",
          package: "vitest",
          from: "1.0.0",
          to: "2.0.0",
          semver: "major",
        },
      }),
      mergeable({
        id: "M-4",
        update: { package: "zod", from: "4.1.0", to: "4.2.0", semver: "patch" },
      }),
      mergeable({ id: "M-5", update: null }),
      mergeable(
        {
          id: "M-6",
          update: { ecosystem: "", package: "zod", from: "4.0.0", to: "4.2.0", semver: "minor" },
        },
        { behind: 1 },
      ),
    ];
    const groups = groupByDependency(cards);
    expect(groups.map((item) => [item.ecosystem, item.package])).toEqual([
      ["npm", "vitest"],
      [null, "zod"],
      ["pip", "vitest"],
      [null, null],
    ]);
    const [vitest, zod] = groups;
    expect(vitest?.cards.map((card) => card.id)).toEqual(["M-1", "M-2"]);
    expect(vitest?.projects).toBe(2);
    expect(vitest?.mergeable).toBe(1);
    expect(vitest?.targets).toEqual(["5.2.0", "5.3.0"]);
    expect(zod?.semver).toBe("minor");
    expect(zod?.cards.map((card) => card.id)).toEqual(["M-4", "M-6"]);
  });
});

describe("Maintain board", () => {
  it("shows only mergeable updates, in the board, Needs you and nothing cancelled", () => {
    const onMergeableOnlyChange = vi.fn<(on: boolean) => void>();
    render(
      <AreaBoard
        board={MAINTAIN_BOARD_FIXTURE}
        now={FIXTURE_NOW}
        cancelled={{ tasks: MAINTAIN_CANCELLED_FIXTURE, limit: 50 }}
        onMergeableOnlyChange={onMergeableOnlyChange}
      />,
    );
    expect(cardIds(column("Inbox"))).toContain("M-8");
    expect(screen.getByText("Cancelled (1)")).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox", { name: "Mergeable only" }));
    expect(onMergeableOnlyChange).toHaveBeenLastCalledWith(true);
    expect(cardIds(column("Inbox")).sort()).toEqual(["M-12", "M-16", "M-7"]);
    expect(cardIds(column("Mergeable"))).toEqual(["M-4"]);
    expect(cardIds(column("Working"))).toEqual([]);
    expect(cardIds(column("Merged"))).toEqual([]);
    expect(screen.getByText(/^4 updates are mergeable: in Inbox or Mergeable/)).toBeTruthy();
    const needsYou = screen.getByRole("list", { name: "Needs you" });
    expect(within(needsYou).getAllByRole("listitem")).toHaveLength(1);
    expect(within(needsYou).getByText("M-4")).toBeTruthy();
    expect(screen.getByText("2 tasks are hidden by Mergeable only.")).toBeTruthy();
    expect(screen.queryByText("Cancelled (1)")).toBeNull();
  });

  it("groups open updates by dependency across projects and stages, mergeable first", () => {
    const onGroupingChange = vi.fn<(grouping: string) => void>();
    const onAction = vi.fn<OnCardAction>();
    render(
      <AreaBoard
        board={MAINTAIN_BOARD_FIXTURE}
        now={FIXTURE_NOW}
        onGroupingChange={onGroupingChange}
        onAction={onAction}
      />,
    );
    const control = screen.getByRole("group", { name: "Group by" });
    fireEvent.click(within(control).getByRole("button", { name: "Dependency" }));
    expect(onGroupingChange).toHaveBeenLastCalledWith("dependency");
    expect(screen.queryByRole("region", { name: "Maintain stages" })).toBeNull();

    const headings = within(screen.getByRole("list", { name: "Updates by dependency" }))
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.firstChild?.textContent);
    expect(headings).toEqual([
      "vitest",
      "zod",
      "actions/checkout",
      "react",
      "typescript",
      "@types/node",
      "eslint",
      "pytest",
      "Other updates",
    ]);

    const vitest = group("vitest");
    // Merged updates stay in their column; M-3 is a merged vitest update.
    expect(cardIds(vitest)).toEqual(["M-7", "M-12", "M-14"]);
    expect(vitest.textContent).toContain("npm");
    expect(vitest.textContent).toContain("3 projects");
    expect(vitest.textContent).toContain("2 of 3 ready to merge");
    expect(vitest.textContent).toContain("5.0.2 to 5.2.0");
    expect(within(vitest).getByText("3 commits behind its base")).toBeTruthy();
    expect(within(group("actions/checkout")).getByText("GitHub Actions")).toBeTruthy();
    expect(within(group("actions/checkout")).getByText("Mergeability not reported")).toBeTruthy();
    expect(within(vitest).getAllByText("Ready to merge")).toHaveLength(2);

    const zod = group("zod");
    expect(cardIds(zod)).toEqual(["M-4", "M-18", "M-23"]);
    expect(
      within(zod)
        .getAllByRole("link", { name: "Bump zod from 4.1.0 to 4.2.0" })
        .map((link) => link.getAttribute("href")),
    ).toEqual(["/maintain/M-4", "/maintain/M-18", "/maintain/M-23"]);
    fireEvent.click(within(zod).getByRole("button", { name: "Approve and merge" }));
    expect(onAction).toHaveBeenCalledWith("M-4", {
      type: "plugin",
      plugin: "core",
      action: "approve-merge",
      confirm: true,
    });
  });

  it("restores grouping and mergeability on history navigation without remounting", () => {
    const board = (
      <AreaBoard
        board={MAINTAIN_BOARD_FIXTURE}
        now={FIXTURE_NOW}
        mergeableOnly={false}
        grouping="stage"
      />
    );
    const view = render(board);
    expect(cardIds(column("Inbox"))).toContain("M-8");
    view.rerender(
      <AreaBoard
        board={MAINTAIN_BOARD_FIXTURE}
        now={FIXTURE_NOW}
        mergeableOnly
        grouping="dependency"
      />,
    );
    expect(cardIds(group("zod"))).toEqual(["M-4"]);
    expect(screen.queryByText("M-8")).toBeNull();
    view.rerender(board);
    expect(cardIds(column("Inbox"))).toContain("M-8");
    expect(screen.queryByRole("list", { name: "Updates by dependency" })).toBeNull();
  });

  it("combines search, Mergeable only and grouping from the URL", () => {
    render(
      <AreaBoard
        board={MAINTAIN_BOARD_FIXTURE}
        now={FIXTURE_NOW}
        filter="zod"
        mergeableOnly
        grouping="dependency"
      />,
    );
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Mergeable only" }).checked).toBe(
      true,
    );
    expect(cardIds(group("zod"))).toEqual(["M-4"]);
    expect(screen.queryByRole("region", { name: /^vitest/ })).toBeNull();
    expect(screen.getByText("1 mergeable update matches the filter.")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "vitest fctry" } });
    expect(cardIds(group("vitest"))).toEqual(["M-12"]);
    cleanup();
    render(
      <AreaBoard
        board={MAINTAIN_BOARD_FIXTURE}
        now={FIXTURE_NOW}
        filter="react"
        mergeableOnly
        grouping="dependency"
      />,
    );
    expect(screen.getByText("No open update matches the filter.")).toBeTruthy();
  });

  it("leaves out the project count for one project and the controls outside core/maintain", () => {
    const fctry: Board = {
      ...MAINTAIN_BOARD_FIXTURE,
      projectId: "fctry",
      columns: MAINTAIN_BOARD_FIXTURE.columns.map((item) => ({
        ...item,
        cards: item.cards.filter((card) => card.projectId === "fctry"),
      })),
    };
    render(<AreaBoard board={fctry} now={FIXTURE_NOW} grouping="dependency" />);
    expect(group("vitest").textContent).not.toContain("project");
    cleanup();
    render(
      <AreaBoard
        board={BUILD_BOARD_FIXTURE}
        now={FIXTURE_NOW}
        mergeableOnly
        grouping="dependency"
      />,
    );
    expect(screen.queryByRole("checkbox", { name: "Mergeable only" })).toBeNull();
    expect(screen.getByRole("region", { name: "Build stages" })).toBeTruthy();
    expect(cardIds(column("Building"))).toHaveLength(4);
  });
});
