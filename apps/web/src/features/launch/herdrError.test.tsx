import { DEFAULT_LAUNCHERS } from "@fctry/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RpcError } from "../../lib/rpc.ts";
import { DETAIL_FIXTURES } from "../detail/fixtures.ts";
import { errorSentence, HERDR_UNREACHABLE, LaunchError, viaHerdr } from "./herdrError.tsx";
import { useLaunchControls } from "./TaskLaunch.tsx";

const HERDR_MESSAGE = "no herdr server is running at /tmp/herdr.sock";

const fixture = DETAIL_FIXTURES.find(
  (entry) => entry.task.status === "active" && entry.task.stage === "building",
);
if (fixture === undefined) throw new Error("no active building fixture");
const task = fixture.task;

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** The daemon with herdr enabled in settings and not running. */
function stubDaemon(): string[] {
  const calls: string[] = [];
  vi.stubGlobal("fetch", (url: string) => {
    const name = url.replace("/api/rpc/", "");
    calls.push(name);
    if (name === "settings.get") {
      return Promise.resolve(
        answer(200, {
          ok: true,
          result: {
            config: {
              port: 4780,
              herdr: { enabled: true },
              launchers: DEFAULT_LAUNCHERS,
              agents: {},
            },
          },
        }),
      );
    }
    return Promise.resolve(
      answer(503, { ok: false, error: { code: "herdr_unavailable", message: HERDR_MESSAGE } }),
    );
  });
  return calls;
}

function Harness() {
  const controls = useLaunchControls();
  return (
    <>
      <LaunchError message={controls.error} />
      {controls.detail(task)}
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("herdr failures", () => {
  it("say herdr is not reachable, with herdr's own message as a quiet second line", async () => {
    const calls = stubDaemon();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Harness />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Start agent" }));
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect((await screen.findByRole("alert")).textContent).toBe(HERDR_UNREACHABLE);
    const detail = screen.getByText(HERDR_MESSAGE);
    expect(detail.className).toBe("t-meta");
    expect(calls).toContain("agent.start");
  });

  it("keep only the sentence where one line is shown, and pass other failures through", async () => {
    const herdr = await viaHerdr(() =>
      Promise.reject(new RpcError("herdr_unavailable", HERDR_MESSAGE)),
    ).catch((error: unknown) => (error as Error).message);
    expect(errorSentence(herdr)).toBe(HERDR_UNREACHABLE);

    const inactive = new RpcError("herdr_unavailable", "Enable the herdr plugin in Plugins.");
    await expect(viaHerdr(() => Promise.reject(inactive))).rejects.toBe(inactive);

    const other = new RpcError("not_found", "Task B-9 not found");
    await expect(viaHerdr(() => Promise.reject(other))).rejects.toBe(other);
    expect(errorSentence("Task B-9 not found")).toBe("Task B-9 not found");
  });
});
