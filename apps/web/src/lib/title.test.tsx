import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { badgedTitle, pageTitle, useDocumentTitle, useTitleBadge } from "./title.ts";

afterEach(() => {
  cleanup();
  document.title = "";
});

/** MutationObserver callbacks run as microtasks: the badge is back before the next paint. */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("badgedTitle", () => {
  it("leaves the title bare at zero", () => {
    expect(badgedTitle("Build – fctry", 0)).toBe("Build – fctry");
    expect(badgedTitle("(3) Build – fctry", 0)).toBe("Build – fctry");
  });

  it("puts the count in front and replaces an earlier one", () => {
    expect(badgedTitle("Build – fctry", 3)).toBe("(3) Build – fctry");
    expect(badgedTitle("(3) Build – fctry", 12)).toBe("(12) Build – fctry");
  });
});

describe("useTitleBadge", () => {
  it("badges the current title and shows none at zero", async () => {
    document.title = pageTitle("Home");
    const { rerender } = renderHook(
      ({ count }) => {
        useTitleBadge(count);
      },
      { initialProps: { count: 0 } },
    );
    await settle();
    expect(document.title).toBe("Home – fctry");
    rerender({ count: 2 });
    await settle();
    expect(document.title).toBe("(2) Home – fctry");
  });

  it("badges a new title of a route while the count stays", async () => {
    document.title = pageTitle("Home");
    renderHook(() => {
      useTitleBadge(3);
    });
    await settle();
    expect(document.title).toBe("(3) Home – fctry");
    // A route's `head` sets the bare title.
    document.title = pageTitle("Build");
    await settle();
    expect(document.title).toBe("(3) Build – fctry");
  });

  it("badges a title set through useDocumentTitle", async () => {
    document.title = pageTitle("Build");
    const { rerender } = renderHook(
      ({ view }) => {
        useTitleBadge(1);
        useDocumentTitle(view);
      },
      { initialProps: { view: undefined as string | undefined } },
    );
    await settle();
    expect(document.title).toBe("(1) Build – fctry");
    rerender({ view: "B-14 Board columns" });
    await settle();
    expect(document.title).toBe("(1) B-14 Board columns – fctry");
  });

  it("changes the count while the title stays", async () => {
    document.title = pageTitle("Build");
    const { rerender } = renderHook(
      ({ count }) => {
        useTitleBadge(count);
      },
      { initialProps: { count: 1 } },
    );
    await settle();
    rerender({ count: 4 });
    await settle();
    expect(document.title).toBe("(4) Build – fctry");
    rerender({ count: 0 });
    await settle();
    expect(document.title).toBe("Build – fctry");
  });
});
