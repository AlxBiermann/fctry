import { afterEach, describe, expect, it, vi } from "vitest";
// Defines fctry-github-settings, as the page does when it loads the plugin's UI module.
import "../../../../../plugins/github/ui.mjs";
import { errorText } from "../../lib/rpc.ts";
import type { PluginFctry } from "./host.ts";
import { el, markdown, onFactoryEvent } from "./host.ts";

const SETTINGS = {
  reviews: true,
  dependabot: true,
  intervalMinutes: 15,
  merge: false,
  mergeMethod: "squash",
};

function status(connected: boolean) {
  return {
    connected,
    login: connected ? "me" : null,
    settings: SETTINGS,
    projects: [{ id: "demo", name: "Demo", repo: "acme/demo" }],
    lastSync: null,
  };
}

/** The GitHub view with a host whose `rpc` answers like the plugin's commands. */
async function mount(rpc: (name: string, input: unknown) => Promise<unknown>) {
  const fctry: PluginFctry = {
    rpc,
    navigate: () => undefined,
    theme: "paper",
    styles: new CSSStyleSheet(),
    el,
    markdown,
    on: onFactoryEvent,
    errorText,
  };
  const view = document.createElement("fctry-github-settings") as HTMLElement & {
    fctry: PluginFctry;
  };
  document.body.append(view);
  view.fctry = fctry;
  const root = view.shadowRoot;
  if (root === null) throw new Error("no shadow root");
  await vi.waitFor(() => {
    expect(root.querySelector("h2")?.closest("section")?.hidden).toBe(false);
  });
  return root;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("the GitHub settings view", () => {
  it("keeps the typed token, its focus and its controls when connecting fails", async () => {
    const rpc = vi.fn((name: string) =>
      Promise.resolve(
        name === "github.connect"
          ? { ...status(false), error: "GitHub rejected the token (401). Save a valid token." }
          : status(false),
      ),
    );
    const root = await mount(rpc);
    const token = root.querySelector<HTMLInputElement>("#token");
    if (token === null) throw new Error("no token field");
    token.value = "ghp_typo";
    token.focus();
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => {
      expect(root.querySelector('[role="alert"]:not([hidden])')?.textContent).toBe(
        "GitHub rejected the token (401). Save a valid token.",
      );
    });
    expect(rpc).toHaveBeenCalledWith("github.connect", { token: "ghp_typo" });
    expect(root.querySelector("#token")).toBe(token);
    expect(token.value).toBe("ghp_typo");
    expect(token.disabled).toBe(false);
    expect(root.activeElement).toBe(token);
  });

  it("updates a setting in place, so the control keeps its identity and focus", async () => {
    let settings = SETTINGS;
    const rpc = vi.fn((name: string, input: unknown) => {
      if (name === "github.configure") settings = { ...settings, ...(input as object) };
      return Promise.resolve({ ...status(true), settings });
    });
    const root = await mount(rpc);
    const reviews = root.querySelector<HTMLInputElement>("#reviews");
    if (reviews === null) throw new Error("no reviews checkbox");
    expect(reviews.checked).toBe(true);
    reviews.focus();
    reviews.checked = false;
    reviews.dispatchEvent(new Event("change"));
    await vi.waitFor(() => {
      expect(rpc).toHaveBeenCalledWith("github.configure", { reviews: false });
    });
    await vi.waitFor(() => {
      expect(reviews.disabled).toBe(false);
    });
    expect(root.querySelector("#reviews")).toBe(reviews);
    expect(reviews.checked).toBe(false);
    expect(root.activeElement).toBe(reviews);
    expect(root.querySelector("#merge-method")?.closest(".field")?.hasAttribute("hidden")).toBe(
      true,
    );
  });
});
