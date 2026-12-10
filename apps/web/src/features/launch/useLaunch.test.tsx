import { DEFAULT_LAUNCHERS } from "@fctry/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DETAIL_FIXTURES } from "../detail/fixtures.ts";
import type { CopyText } from "../settings/AdminLayout.tsx";
import { useLaunch } from "./useLaunch.tsx";

const fixture = DETAIL_FIXTURES.find((entry) => entry.task.worktree_path !== null);
if (fixture === undefined) throw new Error("no detail fixture with a worktree");
const task = fixture.task;

/** The daemon with herdr enabled; records the commands it is asked for. */
function stubDaemon(): string[] {
  const calls: string[] = [];
  vi.stubGlobal("fetch", (url: string) => {
    const name = url.replace("/api/rpc/", "");
    calls.push(name);
    const result =
      name === "settings.get"
        ? { config: { port: 4780, herdr: { enabled: true }, launchers: DEFAULT_LAUNCHERS } }
        : task;
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true, result }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });
  return calls;
}

function Harness({ copy }: { copy: CopyText }) {
  const agent = useLaunch(copy);
  return (
    <>
      {agent.herdr ? (
        <button
          type="button"
          onClick={() => {
            agent.copy(task.id, "continue");
          }}
        >
          Copy prompt
        </button>
      ) : null}
      <span role="status">{agent.status}</span>
      {agent.dialog}
    </>
  );
}

function show(copy: CopyText) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Harness copy={copy} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useLaunch copy", () => {
  it("with herdr on puts the launcher's prompt on the clipboard and starts no agent", async () => {
    const calls = stubDaemon();
    const copy = vi.fn<CopyText>(() => Promise.resolve());
    show(copy);
    fireEvent.click(await screen.findByRole("button", { name: "Copy prompt" }));
    expect(await screen.findByText("Prompt of Continue copied.")).toBeTruthy();
    expect(copy).toHaveBeenCalledWith(`/fctry:continue ${task.id}`);
    expect(calls).not.toContain("herdr.launch");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the prompt and the working directory when the clipboard refuses it", async () => {
    stubDaemon();
    show(() => Promise.reject(new Error("denied")));
    fireEvent.click(await screen.findByRole("button", { name: "Copy prompt" }));
    const dialog = await screen.findByRole("dialog", { name: `Copy prompt for ${task.id}` });
    expect(await within(dialog).findByText(`/fctry:continue ${task.id}`)).toBeTruthy();
    expect(within(dialog).getByText(task.worktree_path ?? "")).toBeTruthy();
  });
});
