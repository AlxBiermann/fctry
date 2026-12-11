import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dependabotPluginFixture, notifyPluginFixture, pluginListFixture } from "./fixtures.ts";
import { usePluginSettingsList } from "./settingsPage.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const LISTED = pluginListFixture.filter(
  (plugin) => plugin.id === dependabotPluginFixture.id || plugin.id === notifyPluginFixture.id,
);

/** A client holding the list and both details, with every later fetch answered by `fetch`. */
function loadedClient(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["plugin.list", {}], LISTED);
  for (const plugin of [dependabotPluginFixture, notifyPluginFixture]) {
    client.setQueryData(["plugin.get", { id: plugin.id }], plugin);
  }
  return client;
}

function renderList(client: QueryClient) {
  return renderHook(() => usePluginSettingsList(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

const ids = (plugins: readonly { id: string }[]) => plugins.map((plugin) => plugin.id);

describe("usePluginSettingsList", () => {
  it("shows why the list failed before its first answer", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"));
    const { result } = renderList(
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );
    await waitFor(() => {
      expect(result.current.error).not.toBeNull();
    });
    expect(result.current).toMatchObject({ ready: false, plugins: [] });
  });

  it("keeps the loaded plugins when a later refetch of the list fails", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"));
    const client = loadedClient();
    const { result } = renderList(client);
    await act(() => client.refetchQueries({ queryKey: ["plugin.list", {}] }));
    expect(client.getQueryState(["plugin.list", {}])?.status).toBe("error");
    expect(result.current.error).toBeNull();
    expect(result.current.ready).toBe(true);
    expect(ids(result.current.plugins)).toEqual(ids(LISTED));
  });

  it("stays ready while a plugin added later waits for its details", () => {
    vi.spyOn(globalThis, "fetch").mockReturnValue(new Promise<Response>(() => undefined));
    const client = loadedClient();
    const { result } = renderList(client);
    act(() => {
      client.setQueryData(
        ["plugin.list", {}],
        [...LISTED, { ...LISTED[0], id: "added", name: "Added" }],
      );
    });
    expect(result.current.ready).toBe(true);
    expect(ids(result.current.plugins)).toEqual(ids(LISTED));
  });
});
