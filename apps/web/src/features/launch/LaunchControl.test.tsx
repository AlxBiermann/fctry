import { DEFAULT_LAUNCHERS, type Launcher, type TaskDetail } from "@fctry/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CARD_FIXTURES, makeCard } from "../cards/fixtures.ts";
import { DETAIL_FIXTURES } from "../detail/fixtures.ts";
import type { LoadedPlugin } from "../plugin-ui/index.ts";
import { LaunchControl } from "./LaunchControl.tsx";
import { launchersFor } from "./launchers.ts";
import { cardAgentAction, copyTarget } from "./TaskLaunch.tsx";

const fixture = DETAIL_FIXTURES.find((entry) => entry.task.worktree_path !== null);
if (fixture === undefined) throw new Error("no detail fixture with a worktree");
const task: TaskDetail = fixture.task;
const worktree = task.worktree_path ?? "";

const pluginLauncher: Launcher = {
  id: "start-codex",
  title: "Start with Codex",
  harness: "codex",
  prompt: "/fctry:start {task.id} on {task.branch}",
};
const launchers: readonly Launcher[] = [...DEFAULT_LAUNCHERS, pluginLauncher];

function control(managed: boolean, copy = vi.fn(() => Promise.resolve())) {
  const onLaunch = vi.fn<(launcher: string, steering: string) => void>();
  render(
    <LaunchControl
      taskId={task.id}
      launchers={launchers}
      managed={managed}
      preferred="continue"
      resolveCopy={(launcher) => Promise.resolve(copyTarget(launcher, task))}
      copy={copy}
      onLaunch={onLaunch}
    />,
  );
  return { onLaunch, copy };
}

afterEach(() => {
  cleanup();
});

describe("LaunchControl", () => {
  it("without a runtime opens the copy field with the rendered prompt and the working directory", async () => {
    const { onLaunch } = control(false);
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    const dialog = screen.getByRole("dialog", { name: `Copy prompt for ${task.id}` });
    expect(await within(dialog).findByText(`/fctry:continue ${task.id}`)).toBeTruthy();
    expect(within(dialog).getByText(worktree)).toBeTruthy();

    fireEvent.change(within(dialog).getByRole("combobox"), {
      target: { value: "start-codex" },
    });
    expect(
      await within(dialog).findByText(`/fctry:start ${task.id} on ${task.branch ?? ""}`),
    ).toBeTruthy();
    expect(onLaunch).not.toHaveBeenCalled();
  });

  it("with a runtime lists every launcher and launches the chosen one", () => {
    const { onLaunch } = control(true);
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    const menu = screen.getByRole("list", { name: `Launchers for ${task.id}` });
    expect(
      within(menu)
        .getAllByRole("button")
        .map((button) => button.textContent)
        .filter((text) => text !== "Copy prompt"),
    ).toEqual(launchers.map((launcher) => launcher.title));
    fireEvent.click(within(menu).getByRole("button", { name: "Start with Codex" }));
    expect(onLaunch).toHaveBeenCalledWith("start-codex", "");
    expect(screen.queryByRole("list", { name: `Launchers for ${task.id}` })).toBeNull();
  });

  it("includes the draft in a copy but never reuses it on reopening the menu", async () => {
    const { copy, onLaunch } = control(true);
    const toggle = screen.getByRole("button", { name: "Start agent" });
    fireEvent.click(toggle);
    const draft = screen.getByRole("textbox", { name: /Steering prompt/ });
    fireEvent.change(draft, { target: { value: "Check {auth} first." } });
    fireEvent.click(screen.getByRole("button", { name: "Copy prompt of Review" }));
    await screen.findByText("Prompt of Review copied.");
    expect(copy).toHaveBeenCalledWith(
      `/fctry:start ${task.id} reviewer\n\nUser instructions:\nCheck {auth} first.`,
    );
    fireEvent.keyDown(draft, { key: "Escape" });
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(onLaunch).toHaveBeenCalledWith("start", "");
  });

  it("with a runtime copies a launcher's prompt instead of launching it", async () => {
    const { onLaunch, copy } = control(true);
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy prompt of Start with Codex" }));
    expect(await screen.findByText("Prompt of Start with Codex copied.")).toBeTruthy();
    expect(copy).toHaveBeenCalledWith(`/fctry:start ${task.id} on ${task.branch ?? ""}`);
    expect(onLaunch).not.toHaveBeenCalled();
  });

  it("with a runtime shows the prompt in the copy field when the clipboard refuses it", async () => {
    control(
      true,
      vi.fn(() => Promise.reject(new Error("denied"))),
    );
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy prompt of Continue" }));
    const dialog = await screen.findByRole("dialog", { name: `Copy prompt for ${task.id}` });
    expect(await within(dialog).findByText(`/fctry:continue ${task.id}`)).toBeTruthy();
    expect(within(dialog).getByText(worktree)).toBeTruthy();
  });

  it("closes the menu on Escape with focus back on the button, and on scroll", () => {
    control(true);
    const toggle = screen.getByRole("button", { name: "Start agent" });
    fireEvent.click(toggle);
    const menu = screen.getByRole("list", { name: `Launchers for ${task.id}` });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(within(menu).getByRole("button", { name: "Start" }), { key: "Escape" });
    expect(screen.queryByRole("list", { name: `Launchers for ${task.id}` })).toBeNull();
    expect(document.activeElement).toBe(toggle);

    fireEvent.click(toggle);
    fireEvent.scroll(document.body);
    expect(screen.queryByRole("list", { name: `Launchers for ${task.id}` })).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("cardAgentAction", () => {
  const working = {
    id: "B-1",
    title: "t",
    process: "core/build",
    stage: "building",
    card: "working",
  };
  const claude = {
    label: "claude",
    harness: "claude-code",
    state: "working",
    herdrName: null,
  } as const;

  it("offers a launch only to an active task without an attached agent in an agent stage", () => {
    expect(cardAgentAction(makeCard(working), "agent")).toBe("launch");
    expect(cardAgentAction(makeCard(working), "human")).toBeNull();
    expect(cardAgentAction(makeCard({ ...working, status: "done" }), "agent")).toBeNull();
    expect(
      cardAgentAction(makeCard({ ...working, agent: claude, agentAttached: true }), "agent"),
    ).toBeNull();
    // The agent named on the card has ended its session: the task needs a new one.
    expect(cardAgentAction(makeCard({ ...working, agent: claude }), "agent")).toBe("launch");
    // A paused card offers `Continue task` in its footer instead.
    expect(
      cardAgentAction(
        makeCard({ ...working, status: "paused", agent: claude, paused: null }),
        "agent",
      ),
    ).toBeNull();
    expect(
      cardAgentAction(
        makeCard({
          ...working,
          status: "paused",
          agent: { ...claude, herdrName: "fctry-b-1" },
          paused: null,
        }),
        "agent",
      ),
    ).toBe("focus");
  });

  it("offers focus for an agent live in herdr and leaves a stale card to its Continue task", () => {
    expect(cardAgentAction(CARD_FIXTURES.blocked, "agent")).toBe("focus");
    expect(cardAgentAction(CARD_FIXTURES.stale, "agent")).toBeNull();
    expect(cardAgentAction({ ...CARD_FIXTURES.stale, agent: claude }, "agent")).toBeNull();
  });

  it("never relaunches a live run, but still offers an attached terminal", () => {
    const pi = { ...claude, runId: "run-1" };
    expect(
      cardAgentAction(makeCard({ ...working, agent: pi, agentAttached: true }), "agent"),
    ).toBeNull();
    expect(
      cardAgentAction(makeCard({ ...working, status: "paused", agent: pi }), "agent"),
    ).toBeNull();
    expect(
      cardAgentAction(makeCard({ ...working, agent: { ...pi, herdrName: "fctry-b-1" } }), "agent"),
    ).toBe("focus");
  });
});

describe("launchersFor", () => {
  function plugin(id: string, projectId: string | null, list: Launcher[]): LoadedPlugin {
    return {
      id,
      version: "0.1.0",
      projectId,
      approved: true,
      manifest: { schema: 1, id, name: id, version: "0.1.0", launchers: list },
    };
  }

  it("keeps the first launcher of an id and drops other projects' plugins", () => {
    const config: Launcher[] = [{ id: "start", title: "Start here", prompt: "/x {task.id}" }];
    const result = launchersFor(
      config,
      [
        plugin("core", null, [...DEFAULT_LAUNCHERS]),
        plugin("other", "elsewhere", [{ id: "other", title: "Other", prompt: "/o" }]),
        plugin("codex", "aletha", [pluginLauncher]),
      ],
      "aletha",
    );
    expect(result.map((launcher) => launcher.title)).toEqual([
      "Start here",
      "Continue",
      "Review",
      "Start with Codex",
    ]);
  });
});
