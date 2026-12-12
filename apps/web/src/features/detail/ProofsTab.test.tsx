import type { Proof, ProofList } from "@fctry/core";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { criterionStatuses } from "./proofs.ts";
import { ProofsTab } from "./ProofsTab.tsx";
import type { FileAccess } from "./types.ts";

const KEY = "key-now";

function proof(id: string, more: Partial<Proof> = {}): Proof {
  return {
    id,
    taskId: "B-1",
    criterionId: "P1",
    kind: "command",
    claim: "ok",
    command: "true",
    expectExit: 0,
    expectOutput: null,
    exitCode: 0,
    passed: true,
    transcriptPath: `transcripts/B-1/${id}.txt`,
    artifactPath: null,
    mime: null,
    caption: null,
    changeKey: KEY,
    createdAt: "2026-01-01T10:00:00.000Z",
    ...more,
  };
}

function list(proofs: Proof[], changeKey: string | null = KEY): ProofList {
  return {
    criteria: [
      {
        id: "P1",
        kind: "command",
        claim: "ok",
        command: "true",
        expectExit: 0,
        expectOutput: null,
      },
      { id: "P2", kind: "screenshot", claim: "shown" },
    ],
    proofs,
    changeKey,
  };
}

function access(loadTranscript: FileAccess["loadTranscript"]): FileAccess {
  return {
    artifactUrl: (_taskId, path) => `/a/${path}`,
    loadTranscript,
    loadDiff: () => Promise.reject(new Error("unused")),
    loadImage: () => Promise.reject(new Error("unused")),
  };
}

/** Opens or closes the transcript; the browser then fires `toggle` by itself. */
async function setOpen(open: boolean): Promise<void> {
  const details = document.querySelector("details");
  if (details === null) throw new Error("no transcript");
  const { promise, resolve } = Promise.withResolvers<unknown>();
  details.addEventListener("toggle", resolve, { once: true });
  details.open = open;
  await promise;
}

afterEach(cleanup);

describe("criterionStatuses", () => {
  it("lets the latest command attempt at the current change decide", () => {
    const failed = proof("new", { passed: false, exitCode: 1 });
    const [p1] = criterionStatuses(list([failed, proof("old")]));
    expect(p1).toMatchObject({ state: "fail", stale: false, commandProof: failed });
  });

  it("counts only a visual proof of the criterion's kind", () => {
    const video = proof("v", { criterionId: "P2", kind: "video", artifactPath: "artifacts/v.mp4" });
    expect(criterionStatuses(list([video]))[1]).toMatchObject({ state: "wait", proofs: [] });
    const shot = { ...video, kind: "screenshot" as const };
    expect(criterionStatuses(list([shot]))[1]?.state).toBe("ok");
  });

  it("shows the latest stale command attempt without a verdict when the change moved", () => {
    const stale = proof("old", { changeKey: "earlier" });
    expect(criterionStatuses(list([stale]))[0]).toMatchObject({
      state: "wait",
      stale: true,
      commandProof: stale,
    });
    expect(criterionStatuses(list([proof("now")], null))[0]?.state).toBe("wait");
  });
});

describe("ProofsTab transcripts", () => {
  it("loads the transcript of the attempt behind the lamp", async () => {
    const load = vi.fn<FileAccess["loadTranscript"]>(() => Promise.resolve("boom"));
    const failed = proof("new", { passed: false, exitCode: 1 });
    render(<ProofsTab taskId="B-1" proofs={list([failed, proof("old")])} files={access(load)} />);
    expect(screen.getByText("P1: failed")).toBeTruthy();
    await setOpen(true);
    expect(await screen.findByText("boom")).toBeTruthy();
    expect(load).toHaveBeenCalledWith("B-1", "transcripts/B-1/new.txt");
  });

  it("retries a failed load when the transcript is opened again", async () => {
    const load = vi
      .fn<FileAccess["loadTranscript"]>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce("second try");
    render(<ProofsTab taskId="B-1" proofs={list([proof("p")])} files={access(load)} />);
    await setOpen(true);
    expect(await screen.findByText(/could not be loaded/)).toBeTruthy();
    await setOpen(false);
    await setOpen(true);
    expect(await screen.findByText("second try")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("drops a loaded transcript when a newer attempt replaces the proof", async () => {
    const load = vi.fn<FileAccess["loadTranscript"]>((_taskId, path) => Promise.resolve(path));
    const files = access(load);
    const { rerender } = render(
      <ProofsTab taskId="B-1" proofs={list([proof("a")])} files={files} />,
    );
    await setOpen(true);
    expect(await screen.findByText("transcripts/B-1/a.txt")).toBeTruthy();
    rerender(<ProofsTab taskId="B-1" proofs={list([proof("b"), proof("a")])} files={files} />);
    expect(screen.queryByText("transcripts/B-1/a.txt")).toBeNull();
    await setOpen(true);
    await waitFor(() => {
      expect(screen.getByText("transcripts/B-1/b.txt")).toBeTruthy();
    });
  });
});
