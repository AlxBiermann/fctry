import type { Proof, ProofList } from "@fctry/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { criterionStatuses } from "./proofs.ts";
import { LAST_CRITERION, ProofsTab, type RemoveCriterion, type RemoveProof } from "./ProofsTab.tsx";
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

describe("ProofsTab removals", () => {
  const files = access(() => Promise.resolve(""));
  const shot = proof("s", {
    criterionId: "P2",
    kind: "screenshot",
    transcriptPath: null,
    artifactPath: "artifacts/B-1/s.png",
  });

  it("offers no removal without the handlers, as on a done task", () => {
    render(<ProofsTab taskId="B-1" proofs={list([proof("p"), shot])} files={files} />);
    expect(screen.queryByRole("button", { name: /More actions|Remove/ })).toBeNull();
    expect(screen.queryByText(LAST_CRITERION)).toBeNull();
  });

  it("removes one proof after the human confirms, with the optional reason", async () => {
    const onRemoveProof = vi.fn<RemoveProof>(() => Promise.resolve());
    render(
      <ProofsTab
        taskId="B-1"
        proofs={list([proof("p"), shot])}
        files={files}
        onRemoveProof={onRemoveProof}
        onRemoveCriterion={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /Remove/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More actions for P2" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove proof" }));
    const dialog = screen.getByRole("dialog", { name: "Remove proof" });
    expect(dialog.textContent).toContain("which passes at the current change");
    fireEvent.change(within(dialog).getByLabelText("Why it is removed (optional)"), {
      target: { value: "  wrong page  " },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove proof" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(onRemoveProof).toHaveBeenCalledWith(shot, "wrong page");
  });

  it("keeps the dialog with the daemon's refusal of a stale removal", async () => {
    const onRemoveProof = vi.fn<RemoveProof>(() =>
      Promise.reject(new Error("Proof p of B-1 not found.")),
    );
    render(
      <ProofsTab
        taskId="B-1"
        proofs={list([proof("p")])}
        files={files}
        onRemoveProof={onRemoveProof}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "More actions for P1" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove proof" }));
    const dialog = screen.getByRole("dialog", { name: "Remove proof" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove proof" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("not found");
    expect(onRemoveProof).toHaveBeenCalledWith(expect.objectContaining({ id: "p" }), null);
  });

  it("removes a criterion only with a reason, naming every proof that goes with it", async () => {
    const onRemoveCriterion = vi.fn<RemoveCriterion>(() => Promise.resolve());
    // A failed earlier attempt is not shown, but goes with P1 too.
    const older = proof("old", { passed: false, exitCode: 1, changeKey: "earlier" });
    render(
      <ProofsTab
        taskId="B-1"
        proofs={list([proof("p"), older, shot])}
        files={files}
        onRemoveCriterion={onRemoveCriterion}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "More actions for P1" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove criterion" }));
    const dialog = screen.getByRole("dialog", { name: "Remove criterion" });
    expect(dialog.textContent).toContain("and its 2 proofs");
    const confirm = within(dialog).getByRole("button", { name: "Remove criterion" });
    fireEvent.click(confirm);
    expect(within(dialog).getByText(/Why it cannot be proven is required/)).toBeTruthy();
    expect(onRemoveCriterion).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText("Why it cannot be proven"), {
      target: { value: "needs hardware" },
    });
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(onRemoveCriterion).toHaveBeenCalledWith(list([]).criteria[0], "needs hardware", [
        "p",
        "old",
      ]);
    });
  });

  it("can remove a proof even after its criterion disappeared from the spec", async () => {
    const onRemoveProof = vi.fn<RemoveProof>(() => Promise.resolve());
    render(
      <ProofsTab
        taskId="B-1"
        proofs={{ ...list([shot]), criteria: [] }}
        files={files}
        onRemoveProof={onRemoveProof}
      />,
    );
    fireEvent.click(screen.getByText(/Other proofs and attempts/));
    fireEvent.click(
      screen.getByRole("button", { name: /More actions for the screenshot proof of P2/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove proof" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Remove proof" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(onRemoveProof).toHaveBeenCalledWith(shot, null);
  });

  it("distinguishes attachments of the same criterion and removes only the chosen one", async () => {
    const second = { ...shot, id: "s2", caption: "After retry" };
    const onRemoveProof = vi.fn<RemoveProof>(() => Promise.resolve());
    render(
      <ProofsTab
        taskId="B-1"
        proofs={list([shot, second])}
        files={files}
        onRemoveProof={onRemoveProof}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: /More actions for the screenshot proof of P2: After retry/,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove proof" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Remove proof" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(onRemoveProof).toHaveBeenCalledWith(second, null);
  });

  it("explains instead of offering to remove the only criterion", () => {
    const only = { ...list([proof("p")]), criteria: list([]).criteria.slice(0, 1) };
    render(
      <ProofsTab
        taskId="B-1"
        proofs={only}
        files={files}
        onRemoveProof={vi.fn()}
        onRemoveCriterion={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "More actions for P1" }));
    expect(screen.queryByRole("button", { name: /Remove criterion/ })).toBeNull();
    expect(screen.getByText(LAST_CRITERION)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove proof" })).toBeTruthy();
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
