import type { PluginDetail } from "@fctry/core";
import { useState, type ReactNode } from "react";
import { TextButton } from "../../components/index.ts";
import { RpcError } from "../../lib/rpc.ts";
import { AppLink } from "../cards/index.ts";
import { PluginButtons, type RunButton } from "../plugins/PluginButtons.tsx";
import { PluginSettingsForm, type SaveSettings } from "../plugins/PluginSettingsForm.tsx";
import {
  ActionError,
  AdminPage,
  AdminSection,
  Checkbox,
  errorMessage,
} from "../settings/AdminLayout.tsx";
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

/** The notification settings, a page of Settings. */
export const NOTIFICATIONS_HREF = "/settings/notifications";

/** The plugin that notifies on the desktop, `/plugins/notify`. */
export const DESKTOP_PLUGIN_HREF = "/plugins/notify";

/**
 * What `plugin.get { id: "notify" }` answered: still loading, not installed (`not_found`), another
 * failure, or the plugin.
 */
export type DesktopPlugin =
  | { status: "loading" }
  | { status: "absent" }
  | { status: "failed"; message: string }
  | { status: "present"; plugin: PluginDetail };

/**
 * The desktop part from the `plugin.get` query: `not_found` means the plugin is not installed,
 * also after it was removed while earlier data is still cached.
 */
export function desktopPluginOf(query: {
  data: PluginDetail | undefined;
  error: Error | null;
}): DesktopPlugin {
  if (query.error instanceof RpcError && query.error.code === "not_found") {
    return { status: "absent" };
  }
  if (query.data !== undefined) return { status: "present", plugin: query.data };
  if (query.error === null) return { status: "loading" };
  return { status: "failed", message: errorMessage(query.error) };
}

export interface NotificationsPageProps {
  /** The desktop part; left out while loading and when the plugin is not installed. */
  desktop: DesktopPlugin;
  /** Runs a declared button's command of the plugin with the input `{}`. */
  onRunButton: RunButton;
  /** Saves the plugin's changed settings: `plugin.configure`. */
  onConfigure: SaveSettings;
  /** Links to the other pages of Settings. */
  nav?: ReactNode;
}

/**
 * Settings, `Notifications`, the one place for them: `In this browser` and, while the plugin
 * `notify` is installed, `On the desktop`.
 */
export function NotificationsPage({
  desktop,
  onRunButton,
  onConfigure,
  nav,
}: NotificationsPageProps) {
  return (
    <AdminPage
      title="Notifications"
      summary="fctry tells you when a task starts to need you: in this browser while a fctry tab is open, and on the desktop through the daemon."
      nav={nav}
    >
      <BrowserPart />
      <DesktopPart desktop={desktop} onRunButton={onRunButton} onConfigure={onConfigure} />
    </AdminPage>
  );
}

/**
 * `In this browser`: asks the browser for permission (only on a click), says what the browser
 * allows, switches fctry's notifications off in this browser, and sends a test.
 */
function BrowserPart() {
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
    <AdminSection
      title="In this browser"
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
  );
}

/** What to do on the plugin page before the plugin can notify, by its state. */
const DESKTOP_STEPS = {
  needs_approval: "Approve it on its plugin page",
  disabled: "Enable it on its plugin page",
  error: "It did not load: see why on its plugin page",
} as const;

/**
 * `On the desktop`: nothing while `plugin.get` loads or when the plugin is not installed. A loaded
 * plugin shows its declared settings, its buttons and a link to its page; otherwise a link says
 * what to do on its page, so nothing is shown that cannot run.
 */
function DesktopPart({
  desktop,
  onRunButton,
  onConfigure,
}: {
  desktop: DesktopPlugin;
  onRunButton: RunButton;
  onConfigure: SaveSettings;
}) {
  if (desktop.status === "loading" || desktop.status === "absent") return null;
  if (desktop.status === "failed") {
    return (
      <AdminSection title="On the desktop">
        <ActionError message={desktop.message} />
      </AdminSection>
    );
  }
  const { plugin } = desktop;
  if (plugin.state !== "enabled") {
    return (
      <AdminSection
        title="On the desktop"
        note="The plugin Desktop notifications lets the daemon notify you on the desktop when a task starts to need you, also when no fctry tab is open."
      >
        <p className={styles.state}>
          <AppLink href={DESKTOP_PLUGIN_HREF}>{DESKTOP_STEPS[plugin.state]}</AppLink>
        </p>
      </AdminSection>
    );
  }
  // Settings kept per project stay on the plugin page, which has the project picker.
  const settings = (plugin.manifest?.settings ?? []).filter(
    (setting) => setting.scope === undefined,
  );
  return (
    <AdminSection
      title="On the desktop"
      note="The daemon notifies you on the desktop when a task starts to need you, also when no fctry tab is open."
    >
      <div className={styles.desktop}>
        {settings.length === 0 ? null : (
          <PluginSettingsForm
            label="Desktop notification settings"
            settings={settings}
            values={plugin.settings.values}
            onSave={onConfigure}
          />
        )}
        <PluginButtons buttons={plugin.buttons} onRun={onRunButton} />
        <p className={styles.state}>
          <AppLink href={DESKTOP_PLUGIN_HREF}>The plugin's files and approval</AppLink>
        </p>
      </div>
    </AdminSection>
  );
}
