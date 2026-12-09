import { afterEach, describe, expect, it, vi } from "vitest";
import { DAEMON_UNREACHABLE, RpcError, errorText, rpc } from "./rpc.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

function answer(status: number, body: unknown) {
  const fetch = vi.fn(() => Promise.resolve(Response.json(body, { status })));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("rpc", () => {
  it("posts the input as the UI and resolves with the result", async () => {
    const fetch = answer(200, { ok: true, result: { id: "B-1", existed: false } });
    await expect(
      rpc("task.create", { project: "demo", kind: "build", title: "Demo" }),
    ).resolves.toEqual({ id: "B-1", existed: false });
    expect(fetch).toHaveBeenCalledWith("/api/rpc/task.create", {
      method: "POST",
      headers: { "content-type": "application/json", "x-fctry-actor": "ui" },
      body: JSON.stringify({ project: "demo", kind: "build", title: "Demo" }),
    });
  });

  it("rejects with the daemon's code, message and every guard reason", async () => {
    answer(409, {
      ok: false,
      error: {
        code: "guard_failed",
        message: "Cannot move B-1 to reviewing.",
        reasons: ["Gate is not green.", "P1 has no passing proof."],
      },
    });
    const error = await rpc("task.advance", { id: "B-1", to: "reviewing" }).catch(
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(RpcError);
    expect(error).toMatchObject({ code: "guard_failed", unreachable: false });
    expect(errorText(error)).toBe(
      "Cannot move B-1 to reviewing.\nGate is not green.\nP1 has no passing proof.",
    );
  });

  it("names an unreachable daemon, which is the only failure worth asking again", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    const error = await rpc("project.list", {}).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: "internal", unreachable: true });
    expect(errorText(error)).toBe(DAEMON_UNREACHABLE);
  });
});
