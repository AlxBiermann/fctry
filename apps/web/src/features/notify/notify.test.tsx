import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NOTIFY_HINT_STORAGE_KEY, NOTIFY_STORAGE_KEY } from "./browser.ts";
import { NotificationsSection } from "./NotificationsSection.tsx";
import { NotifyHint } from "./NotifyHint.tsx";
import { PERMISSION_WORDS } from "./rules.ts";

/** A stand-in for the browser's `Notification` with a settable permission. */
function stubNotification(permission: NotificationPermission, answer = permission) {
  const shown: { title: string; options: NotificationOptions | undefined }[] = [];
  const requestPermission = vi.fn(() => {
    FakeNotification.permission = answer;
    return Promise.resolve(answer);
  });
  class FakeNotification extends EventTarget {
    static permission: NotificationPermission = permission;
    static requestPermission = requestPermission;
    constructor(title: string, options?: NotificationOptions) {
      super();
      shown.push({ title, options });
    }
    close = vi.fn();
  }
  vi.stubGlobal("Notification", FakeNotification);
  return { shown, requestPermission };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function toggle(): HTMLInputElement {
  return screen.getByRole("switch", { name: "Notify me when a task needs you" });
}

function testButton(): HTMLButtonElement {
  return screen.getByRole("button", { name: "Send a test notification" });
}

describe("NotificationsSection", () => {
  it("says the browser does not support notifications without Notification", () => {
    vi.stubGlobal("Notification", undefined);
    render(<NotificationsSection />);
    expect(screen.getByText(PERMISSION_WORDS.unsupported)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Allow notifications" })).toBeNull();
    expect(toggle().disabled).toBe(true);
    expect(testButton().disabled).toBe(true);
  });

  it("asks the browser only on a click and then allows the switch and the test", async () => {
    const { requestPermission, shown } = stubNotification("default", "granted");
    render(<NotificationsSection />);
    expect(screen.getByText(PERMISSION_WORDS.default)).toBeTruthy();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(toggle().disabled).toBe(true);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Allow notifications" }));
      await Promise.resolve();
    });
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(screen.getByText(PERMISSION_WORDS.granted)).toBeTruthy();
    expect(toggle().checked).toBe(true);

    fireEvent.click(testButton());
    expect(shown.map((entry) => entry.title)).toEqual(["fctry notifications work"]);
  });

  it("says how to unblock a denied permission and offers no prompt", () => {
    stubNotification("denied");
    render(<NotificationsSection />);
    expect(screen.getByText(PERMISSION_WORDS.denied)).toBeTruthy();
    expect(PERMISSION_WORDS.denied).toContain("To unblock");
    expect(screen.queryByRole("button", { name: "Allow notifications" })).toBeNull();
    expect(toggle().disabled).toBe(true);
  });

  it("switches fctry's notifications off in this browser and keeps the permission", () => {
    const { requestPermission } = stubNotification("granted");
    render(<NotificationsSection />);
    expect(toggle().checked).toBe(true);
    fireEvent.click(toggle());
    expect(toggle().checked).toBe(false);
    expect(localStorage.getItem(NOTIFY_STORAGE_KEY)).toBe("off");
    expect(testButton().disabled).toBe(true);
    expect(requestPermission).not.toHaveBeenCalled();
    fireEvent.click(toggle());
    expect(localStorage.getItem(NOTIFY_STORAGE_KEY)).toBeNull();
  });
});

describe("NotifyHint", () => {
  const LINE = "Get notified when a task needs you";

  it("links to Settings while rows wait and the browser was never asked", () => {
    stubNotification("default");
    render(<NotifyHint count={2} />);
    expect(screen.getByRole("link", { name: LINE }).getAttribute("href")).toBe(
      "/settings#notifications",
    );
  });

  it("stays away without rows, once asked, or without support", () => {
    stubNotification("default");
    const { rerender } = render(<NotifyHint count={0} />);
    expect(screen.queryByText(LINE)).toBeNull();
    stubNotification("granted");
    rerender(<NotifyHint count={2} />);
    expect(screen.queryByText(LINE)).toBeNull();
    vi.stubGlobal("Notification", undefined);
    rerender(<NotifyHint count={3} />);
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it("remembers a dismissal", () => {
    stubNotification("default");
    render(<NotifyHint count={1} />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss the notification hint" }));
    expect(screen.queryByText(LINE)).toBeNull();
    expect(localStorage.getItem(NOTIFY_HINT_STORAGE_KEY)).toBe("dismissed");
    cleanup();
    render(<NotifyHint count={1} />);
    expect(screen.queryByText(LINE)).toBeNull();
  });
});
