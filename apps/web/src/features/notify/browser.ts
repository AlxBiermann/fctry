import { useSyncExternalStore } from "react";
import { permissionOf, type Notice, type PermissionState } from "./rules.ts";

/** `off` when fctry's notifications are switched off in this browser. */
export const NOTIFY_STORAGE_KEY = "fctry.notify";
/** `dismissed` once the hint on Home was closed. */
export const NOTIFY_HINT_STORAGE_KEY = "fctry.notify.hint";

const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) listener();
}

/**
 * Re-reads on every change made here, in another tab (`storage`), and in the browser's site
 * settings (the permission's `change`, and `focus` where that event is missing).
 */
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener("storage", changed);
    window.addEventListener("focus", changed);
    if ("permissions" in navigator) {
      void navigator.permissions
        .query({ name: "notifications" })
        .then((status) => {
          status.addEventListener("change", changed);
        })
        .catch(() => undefined);
    }
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.removeEventListener("storage", changed);
      window.removeEventListener("focus", changed);
    }
  };
}

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage may be unavailable (private mode); the choice then lasts for this page only.
  }
  changed();
}

export function readPermission(): PermissionState {
  return permissionOf(globalThis);
}

export function readNotifyEnabled(): boolean {
  return stored(NOTIFY_STORAGE_KEY) !== "off";
}

export function setNotifyEnabled(enabled: boolean): void {
  store(NOTIFY_STORAGE_KEY, enabled ? null : "off");
}

export function dismissNotifyHint(): void {
  store(NOTIFY_HINT_STORAGE_KEY, "dismissed");
}

export function usePermission(): PermissionState {
  return useSyncExternalStore(subscribe, readPermission, () => "unsupported");
}

export function useNotifyEnabled(): boolean {
  return useSyncExternalStore(subscribe, readNotifyEnabled, () => true);
}

export function useNotifyHintDismissed(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => stored(NOTIFY_HINT_STORAGE_KEY) === "dismissed",
    () => true,
  );
}

/**
 * Asks the browser for permission; only ever from a click. Allowing it switches fctry's
 * notifications on. Resolves with the new state.
 */
export async function requestPermission(): Promise<PermissionState> {
  if (typeof Notification === "undefined") return "unsupported";
  const result = await Notification.requestPermission();
  if (result === "granted") setNotifyEnabled(true);
  else changed();
  return result;
}

/** Shows `notice`; a click closes it, focuses this tab and opens its page through `open`. */
export function showNotice(notice: Notice, open: (href: string) => void): void {
  const notification = new Notification(notice.title, { body: notice.body, tag: notice.tag });
  notification.addEventListener("click", () => {
    notification.close();
    window.focus();
    open(notice.href);
  });
}

/** What `Send a test notification` shows. */
export const TEST_NOTICE: Notice = {
  title: "fctry notifications work",
  body: "This is how fctry tells you that a task needs you.",
  tag: "fctry-test",
  href: "/settings",
};
