import type { PluginDetail } from "@fctry/core";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RpcError } from "../../lib/rpc.ts";
import { notifyPluginFixture } from "../plugins/fixtures.ts";
import { NOTIFY_HINT_STORAGE_KEY, NOTIFY_STORAGE_KEY } from "./browser.ts";
import {
  desktopPluginOf,
  NotificationsPage,
  type DesktopPlugin,
  type NotificationsPageProps,
} from "./NotificationsPage.tsx";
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

type Handlers = Pick<NotificationsPageProps, "onRunButton" | "onConfigure">;

/** The page with `desktop` and stand-ins for its calls; returns the stand-ins. */
function renderPage(
  desktop: DesktopPlugin = { status: "absent" },
  handlers: Partial<Handlers> = {},
): Handlers {
  const calls: Handlers = {
    onRunButton: handlers.onRunButton ?? vi.fn(() => Promise.resolve(null)),
    onConfigure: handlers.onConfigure ?? vi.fn(() => Promise.resolve()),
  };
  render(<NotificationsPage desktop={desktop} {...calls} />);
  return calls;
}

describe("NotificationsPage, in this browser", () => {
  it("says the browser does not support notifications without Notification", () => {
    vi.stubGlobal("Notification", undefined);
    renderPage();
    expect(screen.getByText(PERMISSION_WORDS.unsupported)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Allow notifications" })).toBeNull();
    expect(toggle().disabled).toBe(true);
    expect(testButton().disabled).toBe(true);
  });

  it("asks the browser only on a click and then allows the switch and the test", async () => {
    const { requestPermission, shown } = stubNotification("default", "granted");
    renderPage();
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
    renderPage();
    expect(screen.getByText(PERMISSION_WORDS.denied)).toBeTruthy();
    expect(PERMISSION_WORDS.denied).toContain("To unblock");
    expect(screen.queryByRole("button", { name: "Allow notifications" })).toBeNull();
    expect(toggle().disabled).toBe(true);
  });

  it("switches fctry's notifications off in this browser and keeps the permission", () => {
    const { requestPermission } = stubNotification("granted");
    renderPage();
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

describe("NotificationsPage, on the desktop", () => {
  /** The shipped plugin: one button, `Send test notification`. */
  const plugin = (state: PluginDetail["state"]): PluginDetail => {
    const [test] = notifyPluginFixture.buttons;
    if (test === undefined) throw new Error("the fixture has no button");
    const loaded = state === "enabled";
    return {
      ...notifyPluginFixture,
      state,
      enabled: state === "enabled" || state === "error",
      approved: state !== "needs_approval",
      loadedAt: loaded ? notifyPluginFixture.loadedAt : null,
      buttons: [
        loaded ? test : { ...test, available: false, reason: "Enable the plugin to use this." },
      ],
    };
  };
  const show = (desktop: DesktopPlugin, handlers: Partial<Handlers> = {}) => {
    stubNotification("granted");
    return renderPage(desktop, handlers);
  };
  const desktopHeading = () => screen.queryByRole("heading", { name: "On the desktop" });
  const pluginLink = (name: string) => screen.getByRole("link", { name }).getAttribute("href");

  it("shows the browser part at once and leaves the desktop out while loading or not installed", () => {
    show({ status: "loading" });
    expect(screen.getByRole("heading", { name: "In this browser" })).toBeTruthy();
    expect(toggle().checked).toBe(true);
    expect(desktopHeading()).toBeNull();
    cleanup();
    show({ status: "absent" });
    expect(desktopHeading()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("runs the plugin's test button and shows its message while the plugin is loaded", async () => {
    const message =
      "Sent through osascript (exit status 0). If nothing showed, allow notifications for Script Editor in System Settings, Notifications.";
    const { onRunButton } = show(
      { status: "present", plugin: plugin("enabled") },
      {
        onRunButton: vi.fn(() => Promise.resolve({ delivery: "osascript", exitCode: 0, message })),
      },
    );
    expect(desktopHeading()).toBeTruthy();
    expect(pluginLink("The plugin's files and approval")).toBe("/plugins/notify");
    fireEvent.click(screen.getByRole("button", { name: "Send test notification" }));
    expect(onRunButton).toHaveBeenCalledWith("notify.test");
    await waitFor(() => {
      expect(screen.getByText(message)).toBeTruthy();
    });
  });

  it("saves the plugin's changed settings through plugin.configure", async () => {
    const { onConfigure } = show({ status: "present", plugin: plugin("enabled") });
    const form = within(screen.getByRole("form", { name: "Desktop notification settings" }));
    fireEvent.click(form.getByRole("checkbox", { name: "Paused tasks" }));
    fireEvent.click(form.getByRole("button", { name: "Save settings" }));
    await waitFor(() => {
      expect(onConfigure).toHaveBeenCalledWith({ paused: true });
    });
  });

  it("says what to do on the plugin page while it waits for approval, is disabled or failed", () => {
    const steps: [PluginDetail["state"], string][] = [
      ["needs_approval", "Approve it on its plugin page"],
      ["disabled", "Enable it on its plugin page"],
      ["error", "It did not load: see why on its plugin page"],
    ];
    for (const [state, step] of steps) {
      show({ status: "present", plugin: plugin(state) });
      expect(desktopHeading()).toBeTruthy();
      expect(pluginLink(step)).toBe("/plugins/notify");
      expect(screen.queryByRole("button", { name: "Send test notification" })).toBeNull();
      cleanup();
    }
  });

  it("reads the plugin.get query: loading, not installed, failed, present", () => {
    expect(desktopPluginOf({ data: undefined, error: null })).toEqual({ status: "loading" });
    const gone = new RpcError("not_found", "Plugin notify not found");
    expect(desktopPluginOf({ data: undefined, error: gone })).toEqual({ status: "absent" });
    // Removed while the earlier answer is still cached.
    expect(desktopPluginOf({ data: notifyPluginFixture, error: gone })).toEqual({
      status: "absent",
    });
    expect(
      desktopPluginOf({ data: undefined, error: new RpcError("internal", "disk full") }),
    ).toEqual({ status: "failed", message: "disk full" });
    expect(desktopPluginOf({ data: notifyPluginFixture, error: null })).toEqual({
      status: "present",
      plugin: notifyPluginFixture,
    });
  });
});

describe("NotifyHint", () => {
  const LINE = "Get notified when a task needs you";

  it("links to Settings while rows wait and the browser was never asked", () => {
    stubNotification("default");
    render(<NotifyHint count={2} />);
    expect(screen.getByRole("link", { name: LINE }).getAttribute("href")).toBe(
      "/settings/notifications",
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
