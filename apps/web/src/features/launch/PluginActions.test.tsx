import type { AvailableAction, PluginActionResult } from "@fctry/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { actionOutcome, PluginActionButtons, usePluginActions } from "./PluginActions.tsx";

const review: AvailableAction = {
  plugin: "checks",
  id: "review",
  title: "Review changes",
  via: "agent",
  confirm: false,
};
const result: PluginActionResult = {
  plugin: review.plugin,
  action: review.id,
  via: "agent",
  exitCode: null,
  lines: ["Started the reviewer.", "Run 27."],
  message: null,
};

function Actions({ item }: { item: AvailableAction }) {
  const actions = usePluginActions([]);
  return (
    <>
      <PluginActionButtons taskId="a-2" actions={[item]} onRequest={actions.request} />
      {actions.dialog}
      <p>{actions.status ?? actions.error}</p>
    </>
  );
}

function show(item: AvailableAction) {
  const calls: unknown[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    calls.push({ url, input: JSON.parse(init.body as string) as unknown });
    return Promise.resolve(Response.json({ ok: true, result: { ...result, via: item.via } }));
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Actions item={item} />
    </QueryClientProvider>,
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("plugin actions", () => {
  it("only starts an agent after confirmation, even when the manifest omits confirmation", async () => {
    const calls = show(review);
    const open = screen.getByRole("button", { name: review.title });
    fireEvent.click(open);
    expect(screen.getByRole("dialog", { name: "Review changes for a-2" })).toBeTruthy();
    expect(screen.getByText(/runtime configured for its role/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    fireEvent.click(open);
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    expect(await screen.findByText("Started the reviewer. Run 27.")).toBeTruthy();
    expect(calls).toEqual([
      { url: "/api/rpc/plugin.action", input: { plugin: "checks", action: "review", task: "a-2" } },
    ]);
  });

  it("keeps existing one-click commands", async () => {
    const calls = show({ ...review, via: "command" });
    fireEvent.click(screen.getByRole("button", { name: review.title }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => {
      expect(calls).toHaveLength(1);
    });
  });

  it("shows the chosen provider and sends instructions only for the confirmed role", async () => {
    const agent = {
      runtime: "plugin/lab",
      role: "reviewer",
      providerName: "My lab",
      projectId: "demo",
    } as const;
    const calls = show({ ...review, agent });
    const open = screen.getByRole("button", { name: review.title });
    fireEvent.click(open);
    expect(screen.getByText(/Reviewer on My lab/)).toBeTruthy();
    const field = () => screen.getByRole("textbox", { name: "Steering prompt (optional)" });
    fireEvent.change(field(), { target: { value: "Discard this" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(open);
    expect((field() as HTMLTextAreaElement).value).toBe("");
    fireEvent.change(field(), { target: { value: "  Check the migration.  " } });
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }));
    await screen.findByText("Started the reviewer. Run 27.");
    expect(calls).toContainEqual({
      url: "/api/rpc/plugin.action",
      input: {
        plugin: "checks",
        action: "review",
        task: "a-2",
        steering: "Check the migration.",
        expectedAgent: { runtime: "plugin/lab", role: "reviewer" },
      },
    });
  });

  it("never reports an agent launch as a shell exit and preserves a refusal", () => {
    expect(actionOutcome(review.title, { ...result, lines: [] })).toEqual({
      failed: false,
      text: "Agent started.",
    });
    expect(actionOutcome(review.title, { ...result, message: "Enable the plugin." })).toEqual({
      failed: true,
      text: "Enable the plugin.",
    });
  });
});
