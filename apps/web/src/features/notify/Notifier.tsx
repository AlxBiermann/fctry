import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { EVENTS_REOPENED } from "../../lib/events.ts";
import { electWhileShown } from "../../lib/leader.ts";
import { rpcQuery } from "../../lib/rpc.ts";
import { useTitleBadge } from "../../lib/title.ts";
import { readNotifyEnabled, readPermission, showNotice } from "./browser.ts";
import { NeedsYouNotifier, mayNotify } from "./rules.ts";

/** The Web Lock the notifying fctry tab holds. */
const NOTIFIER_LOCK = "fctry-notifier";

export interface NotifierProps {
  /** Client-side navigation for a click on a notification. */
  open: (href: string) => void;
}

/** Sets the app badge where the browser has one; cleared at zero. */
function useAppBadge(count: number): void {
  useEffect(() => {
    if (!("setAppBadge" in navigator)) return;
    // Best effort: a page that is not an installed app may be refused the badge.
    void (count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(
      () => undefined,
    );
  }, [count]);
}

/**
 * Tells the human when a task needs them: the count of `Needs you` rows (all projects) in the tab
 * title and the app badge, and, when allowed in Settings, a browser notification for each task that
 * appears there while the page is in the background. Renders nothing.
 */
export function Notifier({ open }: NotifierProps) {
  const dashboard = useQuery(rpcQuery("dashboard.get", {}));
  const { refetch } = dashboard;
  const rows = dashboard.data?.needsYou;
  const count = rows?.length ?? 0;
  useTitleBadge(count);
  useAppBadge(count);

  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  const notifier = useRef<NeedsYouNotifier | null>(null);
  const latest = useRef(rows);
  useEffect(() => {
    latest.current = rows;
    if (rows !== undefined) notifier.current?.snapshot(rows);
  }, [rows]);

  useEffect(() => {
    let leader = false;
    const current = new NeedsYouNotifier({
      canNotify: () =>
        mayNotify({
          permission: readPermission(),
          enabled: readNotifyEnabled(),
          leader,
          visible: document.visibilityState === "visible",
          focused: document.hasFocus(),
        }),
      show: (notice) => {
        showNotice(notice, (href) => {
          openRef.current(href);
        });
      },
    });
    notifier.current = current;
    if (latest.current !== undefined) current.snapshot(latest.current);
    const leave = electWhileShown(
      navigator.locks,
      NOTIFIER_LOCK,
      () => {
        leader = true;
      },
      () => {
        leader = false;
      },
    );
    // The stream was opened again: what it replays was there before, so a fresh read of the
    // current rows is the new baseline.
    function onReopened(): void {
      current.reset();
      void refetch().then((result) => {
        if (result.data !== undefined) current.snapshot(result.data.needsYou);
      });
    }
    window.addEventListener(EVENTS_REOPENED, onReopened);
    return () => {
      window.removeEventListener(EVENTS_REOPENED, onReopened);
      leave();
      current.reset();
      notifier.current = null;
    };
  }, [refetch]);

  return null;
}
