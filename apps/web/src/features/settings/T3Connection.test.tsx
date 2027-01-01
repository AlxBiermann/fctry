import type { CommandOutput } from "@fctry/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentsPage } from "./AgentsPage.tsx";
import { T3Connection } from "./T3Connection.tsx";
import { agentsFixture, agentsProjectFixture } from "./fixtures.ts";

const address = "http://127.0.0.1:3773/mcp";
const expiresAt = "2027-01-01T10:00:00.000Z";
const login = "http://127.0.0.1:3773/oauth/mcp/authorize?state=once";
const button = (name: string) => screen.getByRole("button", { name });

function connection(rejectCheck = false) {
  const calls: { name: string; input: unknown }[] = [];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let status: CommandOutput<"t3.status"> = {
    status: "disconnected",
    endpoint: null,
    expiresAt: null,
    message: null,
  };
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const name = url.slice("/api/rpc/".length);
    calls.push({ name, input: JSON.parse(init.body as string) as unknown });
    const reply = (result: unknown) => Promise.resolve(Response.json({ ok: true, result }));
    switch (name) {
      case "t3.status":
        return reply(status);
      case "t3.connect":
        status = { status: "pending", endpoint: address, expiresAt, message: null };
        return reply({ url: login, expiresAt });
      case "t3.check":
        if (rejectCheck) {
          const message = "Access rejected.";
          status = { ...status, status: "error", message };
          return Promise.resolve(
            Response.json({ ok: false, error: { code: "conflict", message } }),
          );
        }
        return reply({
          matched: ["One"],
          missing: ["Two"],
          needsModel: ["One"],
          providers: [{ id: "instance", name: "Provider", models: [{ id: "a", name: "A" }] }],
        });
      case "t3.disconnect":
        status = { status: "disconnected", endpoint: null, expiresAt: null, message: null };
        return reply(status);
      default:
        throw new Error("Unexpected RPC");
    }
  });
  render(
    <QueryClientProvider client={client}>
      <T3Connection />
    </QueryClientProvider>,
  );
  return {
    calls,
    approve: async () => {
      status = { ...status, status: "connected" };
      await client.invalidateQueries({ queryKey: ["t3.status"] });
    },
  };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("T3 Code in agent settings", () => {
  it("only starts OAuth on request, keeps the approval in T3 and checks projects without launching", async () => {
    const { calls, approve } = connection();
    fireEvent.click(await screen.findByRole("button", { name: "Connect T3 Code" }));
    expect(calls.map((c) => c.name)).toEqual(["t3.status"]);
    expect((button("Get sign-in link") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Local MCP URL"), { target: { value: address } });
    fireEvent.click(button("Get sign-in link"));
    const link = await screen.findByRole("link", { name: /Open T3 Code sign-in/ });
    expect(link.getAttribute("href")).toBe(login);
    expect(link.getAttribute("rel")).toContain("noreferrer");
    expect(calls).toContainEqual({ name: "t3.connect", input: { endpoint: address } });
    await approve();
    fireEvent.click(await screen.findByRole("button", { name: "Check projects and models" }));
    expect(await screen.findByText("Connection verified")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /sign-in/ })).toBeNull();
    expect(screen.getByText(/same repository folder once in T3 Code for Two/)).toBeTruthy();
    expect(screen.getByText(/Choose a provider and model for One/)).toBeTruthy();
    expect(document.querySelector("#fctry-t3-models-instance option")?.getAttribute("value")).toBe(
      "a",
    );
    fireEvent.click(button("Disconnect"));
    await screen.findByRole("button", { name: "Connect T3 Code" });
    expect(screen.queryByText("Connection verified")).toBeNull();
    expect(calls.filter((c) => c.name !== "t3.status").map((c) => c.name)).toEqual([
      "t3.connect",
      "t3.check",
      "t3.disconnect",
    ]);
  });
  it("offers a new sign-in immediately when checking a revoked connection", async () => {
    const { approve } = connection(true);
    await screen.findByRole("button", { name: "Connect T3 Code" });
    await approve();
    fireEvent.click(await screen.findByRole("button", { name: "Check projects and models" }));
    await screen.findByRole("button", { name: "Connect T3 Code" });
    expect(await screen.findByText("Access rejected.")).toBeTruthy();
    expect(screen.queryByText(/Signed in on this machine/)).toBeNull();
  });
  it("saves a supervised role without a command and checks custom model pairs", async () => {
    const onSave = vi.fn();
    render(<AgentsPage view={agentsFixture} onSave={onSave} />);
    fireEvent.click(button("Edit Build"));
    const build = within(screen.getByRole("region", { name: "Build" }));
    const select = build.getByLabelText("Reviewer runs in");
    fireEvent.change(select, { target: { value: "t3" } });
    expect(build.queryByLabelText("Reviewer command")).toBeNull();
    fireEvent.click(build.getByText("Choose a provider and model"));
    fireEvent.change(build.getByLabelText("Reviewer provider ID"), {
      target: { value: " local " },
    });
    fireEvent.click(button("Save Build"));
    expect(await screen.findByText(/enter both the T3 Code provider ID and model/)).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(build.getByLabelText("Reviewer model"), { target: { value: " test-model " } });
    fireEvent.change(select, { target: { value: "acp" } });
    expect(build.getByLabelText<HTMLInputElement>("Reviewer command").value).toContain(
      "claude-agent-acp",
    );
    fireEvent.change(select, { target: { value: "t3" } });
    fireEvent.click(button("Save Build"));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith(
        "core/build",
        expect.objectContaining({
          runtime: {
            reviewer: { kind: "t3", modelSelection: { instanceId: "local", model: "test-model" } },
          },
        }),
      );
    });
  });
  it("distinguishes inherited T3 Code from copying a prompt with herdr off", () => {
    const onSave = vi.fn();
    render(
      <AgentsPage
        view={{
          ...agentsProjectFixture,
          defaults: { "core/build": { runtime: { reviewer: { kind: "t3" } } } },
        }}
        onSave={onSave}
      />,
    );
    fireEvent.click(button("Edit Build"));
    const build = within(screen.getByRole("region", { name: "Build" }));
    const select = build.getByLabelText("Reviewer runs in");
    expect(
      within(select).getByRole("option", { name: "As for all projects: T3 Code" }),
    ).toBeTruthy();
    expect(build.getByText(/Inherits the T3 Code setup/)).toBeTruthy();
    fireEvent.change(select, { target: { value: "t3" } });
    fireEvent.click(button("Save Build"));
    expect(onSave.mock.calls[0]?.[0]).toBe("core/build");
    expect(onSave.mock.calls[0]?.[1]).toMatchObject({ runtime: { reviewer: { kind: "t3" } } });
  });
});
