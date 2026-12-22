import { TextButton, textButtonClassName } from "../../components/index.ts";
import { AppLink } from "../cards/index.ts";
import { dismissNotifyHint, useNotifyHintDismissed, usePermission } from "./browser.ts";
import { NOTIFICATIONS_HREF } from "./NotificationsPage.tsx";
import styles from "./notify.module.css";

export interface NotifyHintProps {
  /** Rows under `Needs you`; the hint shows only when there are some. */
  count: number;
}

/**
 * One quiet line under the `Needs you` header while the browser was never asked for permission:
 * a link to the `Notifications` page of Settings. `Dismiss` hides it for good in this browser.
 */
export function NotifyHint({ count }: NotifyHintProps) {
  const permission = usePermission();
  const dismissed = useNotifyHintDismissed();
  if (count === 0 || permission !== "default" || dismissed) return null;
  return (
    <p className={styles.hint}>
      <AppLink href={NOTIFICATIONS_HREF} className={textButtonClassName}>
        Get notified when a task needs you
      </AppLink>
      <TextButton
        className={styles.dismiss}
        aria-label="Dismiss the notification hint"
        onClick={dismissNotifyHint}
      >
        Dismiss
      </TextButton>
    </p>
  );
}
