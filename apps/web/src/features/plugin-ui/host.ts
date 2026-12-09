import type { CommandInput, CommandName, Theme } from "@fctry/core";
import { useRouter } from "@tanstack/react-router";
import { useMemo } from "react";
import { rpc } from "../../lib/rpc.ts";
import { useTheme } from "../../shell/index.ts";
import { pluginStyles } from "./styles.ts";

/** The `fctry` property the host sets on every plugin element. */
export interface PluginFctry {
  /** Runs a registry command (plugin commands included) as the human at the UI. */
  rpc: (name: string, input: unknown) => Promise<unknown>;
  /** Navigates inside the app to a path such as `/build/B-14`. */
  navigate: (path: string) => void;
  theme: Theme;
  /** The primitive classes (`lamp`, `verdict`, `kv`, `panel`, `button`) for `adoptedStyleSheets`. */
  styles: CSSStyleSheet;
}

// Plugin commands (`<pluginId>.<verb>`) are not in the core registry's names; the daemon
// validates every name and input, so the call is passed through untyped.
const pluginRpc = (name: string, input: unknown): Promise<unknown> =>
  rpc(name as CommandName, input as CommandInput<CommandName>);

/** The `fctry` object for plugin elements; a new object when the theme changes. */
export function usePluginFctry(): PluginFctry {
  const router = useRouter();
  const theme = useTheme();
  return useMemo(
    () => ({
      rpc: pluginRpc,
      navigate: (path: string) => {
        void router.navigate({ href: path });
      },
      theme,
      styles: pluginStyles(),
    }),
    [router, theme],
  );
}
