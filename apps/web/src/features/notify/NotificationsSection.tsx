import { useState } from "react";
import { TextButton } from "../../components/index.ts";
import { ActionError, AdminSection, Checkbox, errorMessage } from "../settings/AdminLayout.tsx";
import {
  TEST_NOTICE,
  requestPermission,
  setNotifyEnabled,
  showNotice,
  useNotifyEnabled,
  usePermission,
} from "./browser.ts";
import { PERMISSION_WORDS } from "./rules.ts";
import styles from "./notify.module.css";

/** The anchor of the section, for links from elsewhere: `/settings#notifications`. */
export const NOTIFICATIONS_ANCHOR = "notifications";

/**
 * Settings, `Notifications`: asks the browser for permission (only on a click), says what the
 * browser allows, switches fctry's notifications off in this browser, and sends a test.
 */
export function NotificationsSection() {
  const permission = usePermission();
  const enabled = useNotifyEnabled();
  const [failure, setFailure] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const granted = permission === "granted";

  function ask(): void {
    setAsking(true);
    setFailure(null);
    requestPermission()
      .catch((reason: unknown) => {
        setFailure(errorMessage(reason));
      })
      .finally(() => {
        setAsking(false);
      });
  }

  function sendTest(): void {
    setFailure(null);
    try {
      // A click only focuses the tab: Settings is already open.
      showNotice(TEST_NOTICE, () => undefined);
    } catch (reason) {
      setFailure(errorMessage(reason));
    }
  }

  return (
    <div id={NOTIFICATIONS_ANCHOR} className={styles.anchor}>
      <AdminSection
        title="Notifications"
        note="When a task starts to need you while this page is in the background, the browser shows a notification. With several fctry tabs open, one of them notifies."
      >
        <div className={styles.settings}>
          <p className={styles.state}>
            <span className="visually-hidden">Browser permission: </span>
            {PERMISSION_WORDS[permission]}
          </p>
          {permission === "default" ? (
            <div>
              <TextButton disabled={asking} onClick={ask}>
                Allow notifications
              </TextButton>
            </div>
          ) : null}
          <Checkbox
            switchRole
            label="Notify me when a task needs you"
            hint="Stored in this browser. Turning it off leaves the browser permission as it is."
            checked={granted && enabled}
            disabled={!granted}
            onChange={(event) => {
              setNotifyEnabled(event.currentTarget.checked);
            }}
          />
          <div>
            <TextButton disabled={!granted || !enabled} onClick={sendTest}>
              Send a test notification
            </TextButton>
          </div>
          <ActionError message={failure} />
        </div>
      </AdminSection>
    </div>
  );
}
