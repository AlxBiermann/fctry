import type { FactoryEvent } from "@fctry/core";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
// Defines fctry-github-security-vulnerabilities and fctry-github-security-task, as the page does when it
// loads the plugin's UI module.
import "../../../../../plugins/github-security/ui.mjs";
import { FACTORY_EVENT } from "../../lib/events.ts";
import { errorText } from "../../lib/rpc.ts";
import type { PluginFctry } from "./host.ts";
import { el, markdown, onFactoryEvent } from "./host.ts";

type Rpc = (name: string, input: unknown) => Promise<unknown>;
type SecurityElement = HTMLElement & { fctry: PluginFctry; project: unknown; task: unknown };

function work(over: Record<string, unknown> = {}) {
  return {
    id: null,
    process: null,
    href: null,
    stage: null,
    status: null,
    pr: null,
    gate: null,
    review: null,
    ...over,
  };
}

/** An affected runtime dependency in Billing with a verified patch bump. */
function alertRow(over: Record<string, unknown> = {}) {
  return {
    number: 12,
    state: "open",
    createdAt: "2026-11-02T09:00:00Z",
    updatedAt: "2026-11-02T09:00:00Z",
    fixedAt: null,
    severity: "high",
    ecosystem: "npm",
    package: "example-lib",
    manifest: "package.json",
    scope: "runtime",
    relationship: "direct",
    ghsa: "GHSA-aaaa-bbbb-cccc",
    cve: "CVE-2026-0001",
    range: "< 2.4.3",
    patched: "2.4.3",
    url: "https://github.com/acme/billing/security/dependabot/12",
    advisoryUrl: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc",
    approach: "bump",
    reason: "Direct dependency with a compatible patch release.",
    installed: "2.4.1",
    source: "package-lock.json",
    target: "2.4.3",
    files: ["package.json", "package-lock.json"],
    matches: [],
    project: "billing",
    projectName: "Billing",
    repo: "acme/billing",
    repoId: "101",
    revision: "3f2c1a9",
    token: "t1",
    action: "bump",
    work: null,
    previous: [],
    candidates: [],
    covers: ["CVE-2026-0001"],
    canPrepare: true,
    canPlan: true,
    ...over,
  };
}

function coverage(over: Record<string, unknown> = {}) {
  return {
    id: "billing",
    name: "Billing",
    repo: "acme/billing",
    state: "ready",
    attemptedAt: "2026-12-14T08:00:00Z",
    syncedAt: "2026-12-14T08:00:00Z",
    retryAt: null,
    message: null,
    ...over,
  };
}

interface Occurrence {
  ghsa: string;
  cve: string | null;
}

function list(rows: Occurrence[], projects: unknown[] = [coverage()], connector = "ready") {
  const vulnerabilities = [...Map.groupBy(rows, (row) => row.ghsa).entries()].map(
    ([ghsa, occurrences]) => ({
      ghsa,
      cve: occurrences[0]?.cve ?? null,
      occurrences,
    }),
  );
  return { connector, projects, vulnerabilities };
}

function host(rpc: Rpc, navigate: (path: string) => void): PluginFctry {
  return {
    rpc,
    navigate,
    theme: "paper",
    styles: new CSSStyleSheet(),
    el,
    markdown,
    on: onFactoryEvent,
    errorText,
  };
}

/** The element as the host mounts it: the scope property first, then `fctry`. */
function mount(
  tag: "fctry-github-security-vulnerabilities" | "fctry-github-security-task",
  scope: { project?: unknown; task?: unknown },
  rpc: Rpc,
  navigate: (path: string) => void = () => undefined,
) {
  const element = document.createElement(tag) as SecurityElement;
  document.body.append(element);
  if (scope.task !== undefined) element.task = scope.task;
  if (scope.project !== undefined) element.project = scope.project;
  element.fctry = host(rpc, navigate);
  const root = element.shadowRoot;
  if (root === null) throw new Error("no shadow root");
  return { element, root };
}

function byFocus(root: ShadowRoot, key: string): HTMLElement {
  for (const node of root.querySelectorAll<HTMLElement>("[data-focus]")) {
    if (node.dataset.focus === key) return node;
  }
  throw new Error(`no control ${key}`);
}

function byText(root: ShadowRoot, selector: string, text: string): HTMLElement {
  for (const node of root.querySelectorAll<HTMLElement>(selector)) {
    if (node.textContent === text) return node;
  }
  throw new Error(`no ${selector} "${text}"`);
}

const calls = (rpc: Mock<Rpc>, name: string) =>
  rpc.mock.calls.filter(([called]) => called === name).map(([, input]) => input);

const KEY = "billing/101/12";

afterEach(() => {
  document.body.replaceChildren();
});

describe("the GitHub Security view", () => {
  it("follows the sidebar project, drops an answer for a project left behind and never syncs on load", async () => {
    const late = Promise.withResolvers<unknown>();
    const storefrontRow = alertRow({
      project: "storefront",
      projectName: "Storefront",
      repoId: "202",
    });
    const storefront = coverage({ id: "storefront", name: "Storefront" });
    const rpc = vi.fn<Rpc>((_name, input) => {
      const project =
        typeof input === "object" && input !== null && "project" in input
          ? input.project
          : undefined;
      if (project === "billing") return late.promise;
      if (project === "storefront") return Promise.resolve(list([storefrontRow], [storefront]));
      return Promise.resolve(list([alertRow(), storefrontRow], [coverage(), storefront]));
    });
    const { element, root } = mount(
      "fctry-github-security-vulnerabilities",
      { project: { id: "billing" } },
      rpc,
    );
    element.project = { id: "storefront" };
    await vi.waitFor(() => {
      expect(root.querySelector(".groups")?.textContent).toContain("Storefront");
    });
    late.resolve(list([alertRow()]));
    await Promise.resolve();
    await Promise.resolve();
    expect(root.querySelector(".groups")?.textContent).not.toContain("Billing");

    element.project = null;
    await vi.waitFor(() => {
      expect(root.querySelector(".groups")?.textContent).toContain("Billing");
    });
    expect(calls(rpc, "github-security.list")).toEqual([
      { project: "billing" },
      { project: "storefront" },
      {},
    ]);
    expect(calls(rpc, "github-security.sync")).toEqual([]);
  });

  it("immediately removes private disclosures on project removal, even during an older sync", async () => {
    const pending = Promise.withResolvers<unknown>();
    const hidden = Promise.withResolvers<unknown>();
    const rpc = vi
      .fn<Rpc>()
      .mockResolvedValueOnce(list([alertRow()]))
      .mockReturnValueOnce(pending.promise)
      .mockReturnValueOnce(hidden.promise);
    const { root } = mount("fctry-github-security-vulnerabilities", { project: null }, rpc);
    await vi.waitFor(() => {
      byFocus(root, `toggle:${KEY}`).click();
    });
    expect(root.textContent).toContain("CVE-2026-0001");
    byText(root, "button", "Sync now").click();
    const removed: FactoryEvent = {
      ...changed(2, "billing"),
      type: "project.removed",
      actor: "ui",
      data: { name: "Billing" },
    };
    window.dispatchEvent(new CustomEvent(FACTORY_EVENT, { detail: removed }));
    expect(root.textContent).not.toContain("CVE-2026-0001");
    pending.resolve(list([alertRow()]));
    hidden.resolve(list([], []));
    await vi.waitFor(() => {
      expect(root.querySelector(".empty h3")?.textContent).toBe("No projects enabled");
    });
    expect(root.textContent).not.toContain("example-lib");
  });

  it("flags incompatible work in the next action and keeps its task accessible without offering a second Fix", async () => {
    const navigate = vi.fn();
    const rpc = vi.fn<Rpc>(() =>
      Promise.resolve(
        list([
          alertRow({
            action: "reconsider",
            reason: "The approved target changed.",
            canPrepare: false,
            canPlan: false,
            work: work({ id: "X-1", href: "/build/X-1?project=billing" }),
          }),
        ]),
      ),
    );
    const { root } = mount(
      "fctry-github-security-vulnerabilities",
      { project: null },
      rpc,
      navigate,
    );
    await vi.waitFor(() => {
      expect(root.querySelector(".next")?.textContent).toContain("Review scope");
    });
    byFocus(root, `toggle:${KEY}`).click();
    expect(root.querySelector(".detail")?.textContent).toContain("The approved target changed.");
    expect(root.textContent).not.toContain("Prepare another bump");
    byFocus(root, "work:X-1").click();
    expect(navigate).toHaveBeenCalledWith("/build/X-1?project=billing");
  });

  it("counts vulnerabilities rather than reports, filtering affected projects before showing risk and fixes", async () => {
    const rpc = vi.fn<Rpc>(() =>
      Promise.resolve(
        list(
          [
            alertRow({ cvss: { version: "v4", score: 8.2 } }),
            alertRow({
              project: "storefront",
              projectName: "Storefront",
              repo: "acme/storefront",
              repoId: "202",
              number: 3,
              package: "wrapper",
              severity: "critical",
              target: null,
              patched: "4.0.0",
            }),
          ],
          [coverage(), coverage({ id: "storefront", name: "Storefront" })],
        ),
      ),
    );
    const { root } = mount("fctry-github-security-vulnerabilities", { project: null }, rpc);
    await vi.waitFor(() => {
      expect(root.querySelector(".count")?.textContent).toBe("1 vulnerability in 2 projects.");
    });
    expect(root.querySelectorAll(".group")).toHaveLength(1);
    expect(root.querySelector(".group .name")?.textContent).toBe("CVE-2026-0001");
    expect(root.querySelector(".group .summary")?.textContent).toContain("GHSA-aaaa-bbbb-cccc");
    expect(root.querySelector(".risk .sev")?.textContent).toBe("Critical");
    expect(root.querySelector(".risk")?.textContent).toContain("CVSS v4 8.2");
    expect(root.querySelector(".rows")?.textContent).toContain("First patch 4.0.0");
    expect(root.querySelector(".rows")?.textContent).not.toContain("#12");
    const group = root.querySelector<HTMLSelectElement>("#filter-group");
    if (group === null) throw new Error("no grouping control");
    group.value = "package";
    group.dispatchEvent(new Event("change"));
    expect(root.querySelectorAll(".group")).toHaveLength(2);
    expect(root.querySelector(".count")?.textContent).toBe("1 vulnerability in 2 projects.");
    const search = root.querySelector<HTMLInputElement>("#search");
    if (search === null) throw new Error("no search field");
    search.value = "billing";
    search.dispatchEvent(new Event("input"));
    expect(root.querySelector(".count")?.textContent).toBe("1 vulnerability in 1 project.");
    expect(root.querySelector(".risk .sev")?.textContent).toBe("High");
    expect(root.querySelector(".rows")?.textContent).not.toContain("Storefront");
  });

  it("filters while typing without moving focus, and tells no matches from no open vulnerabilities", async () => {
    const rows = [
      alertRow(),
      alertRow({
        number: 7,
        package: "left-pad",
        ghsa: "GHSA-zzzz-yyyy-xxxx",
        cve: null,
        severity: "critical",
      }),
    ];
    const rpc = vi.fn<Rpc>(() => Promise.resolve(list(rows)));
    const { root } = mount("fctry-github-security-vulnerabilities", { project: null }, rpc);
    await vi.waitFor(() => {
      expect(root.querySelectorAll(".group")).toHaveLength(2);
    });
    const search = root.querySelector<HTMLInputElement>("#search");
    if (search === null) throw new Error("no search field");
    search.focus();
    search.value = "ghsa-zzzz";
    search.dispatchEvent(new Event("input"));
    expect(root.querySelectorAll(".group")).toHaveLength(1);
    expect(root.querySelector(".group .name")?.textContent).toBe("GHSA-zzzz-yyyy-xxxx");
    expect(root.querySelector(".group .summary")?.textContent).toContain("npm / left-pad");
    expect(root.querySelector("#search")).toBe(search);
    expect(root.activeElement).toBe(search);

    search.value = "nothing-like-this";
    search.dispatchEvent(new Event("input"));
    expect(root.querySelector(".empty h3")?.textContent).toBe("No matches");
    expect(root.activeElement).toBe(search);
    byFocus(root, "empty:clear").click();
    expect(search.value).toBe("");
    expect(root.activeElement).toBe(search);
    expect(root.querySelectorAll(".group")).toHaveLength(2);

    rpc.mockImplementation(() =>
      Promise.resolve(list([alertRow({ state: "fixed", action: "closed" })])),
    );
    window.dispatchEvent(new CustomEvent(FACTORY_EVENT, { detail: changed(1, "billing") }));
    await vi.waitFor(() => {
      expect(root.querySelector(".empty h3")?.textContent).toBe("No open vulnerabilities");
    });
  });

  it("shows project, files and vulnerabilities before preparing a bump, prepares once and opens the task", async () => {
    const prepared = Promise.withResolvers<unknown>();
    const navigate = vi.fn<(path: string) => void>();
    const rpc = vi.fn<Rpc>((name) =>
      name === "github-security.prepare"
        ? prepared.promise
        : Promise.resolve(list([alertRow({ covers: ["CVE-2026-0001", "GHSA-zzzz-yyyy-xxxx"] })])),
    );
    const { root } = mount(
      "fctry-github-security-vulnerabilities",
      { project: { id: "billing" } },
      rpc,
      navigate,
    );
    await vi.waitFor(() => {
      expect(byFocus(root, `act:${KEY}`).textContent).toBe("Prepare version bump");
    });
    byFocus(root, `act:${KEY}`).click();

    const step = root.querySelector<HTMLElement>(".confirm");
    if (step === null) throw new Error("no confirmation step");
    expect(root.activeElement).toBe(byFocus(root, `confirm:${KEY}`));
    expect(step.textContent).toContain("Billing");
    expect(step.textContent).toContain("example-lib 2.4.1 → 2.4.3");
    expect(step.textContent).toContain("package-lock.json");
    expect(step.textContent).toContain("CVE-2026-0001, GHSA-zzzz-yyyy-xxxx");
    expect(step.textContent).toContain("Start agent");
    expect(calls(rpc, "github-security.prepare")).toEqual([]);

    byFocus(root, `do:${KEY}`).click();
    byFocus(root, `do:${KEY}`).click();
    expect(calls(rpc, "github-security.prepare")).toEqual([
      { project: "billing", number: 12, token: "t1", approach: "bump" },
    ]);
    prepared.resolve({ ok: true, message: "Prepared X-3.", href: "/build/X-3?project=billing" });
    await vi.waitFor(() => {
      expect(navigate).toHaveBeenCalledWith("/build/X-3?project=billing");
    });
  });

  it("offers a new verified bump after cancellation and hides private details if access cannot be rechecked", async () => {
    const rpc = vi.fn<Rpc>(() =>
      Promise.resolve(
        list([alertRow({ action: "replan", previous: [work({ status: "cancelled" })] })]),
      ),
    );
    const { root } = mount("fctry-github-security-vulnerabilities", { project: null }, rpc);
    await vi.waitFor(() => {
      expect(byFocus(root, `act:${KEY}`).textContent).toBe("Prepare another bump");
    });
    byFocus(root, `act:${KEY}`).click();
    expect(root.querySelector(".confirm")?.textContent).toContain("example-lib");
    rpc.mockRejectedValue(new Error("Connection lost"));
    window.dispatchEvent(new CustomEvent(FACTORY_EVENT, { detail: changed(2, "billing") }));
    await vi.waitFor(() => {
      expect(root.textContent).toContain("Connection lost");
    });
    expect(root.textContent).not.toContain("example-lib");
    expect(root.querySelector(".confirm")).toBeNull();
  });

  it("renews the vulnerability after a stale confirmation and asks again with the revised recommendation", async () => {
    let current = alertRow();
    const rpc = vi.fn<Rpc>((name) => {
      if (name === "github-security.prepare") {
        current = alertRow({ token: "t2", target: "2.4.4", installed: "2.4.2" });
        return Promise.resolve({
          ok: false,
          message: "The vulnerability changed on GitHub. Check it again.",
          href: null,
        });
      }
      return Promise.resolve(list([current]));
    });
    const { root } = mount(
      "fctry-github-security-vulnerabilities",
      { project: { id: "billing" } },
      rpc,
    );
    await vi.waitFor(() => {
      byFocus(root, `act:${KEY}`).click();
    });
    const confirm = byFocus(root, `do:${KEY}`);
    confirm.focus();
    confirm.click();
    await vi.waitFor(() => {
      expect(root.querySelector('.confirm [role="alert"].error:last-child')?.textContent).toBe(
        "The vulnerability changed on GitHub. Check it again.",
      );
    });
    const step = root.querySelector<HTMLElement>(".confirm");
    expect(step?.textContent).toContain("example-lib 2.4.2 → 2.4.4");
    expect(step?.textContent).toContain("This vulnerability changed since you opened this step.");
    expect(calls(rpc, "github-security.list")).toHaveLength(2);
    expect(root.activeElement).toBe(byFocus(root, `do:${KEY}`));

    byFocus(root, `do:${KEY}`).click();
    expect(calls(rpc, "github-security.prepare").at(-1)).toEqual({
      project: "billing",
      number: 12,
      token: "t2",
      approach: "bump",
    });
  });

  it("opens no address that is not a github.com link or a local path", async () => {
    const navigate = vi.fn<(path: string) => void>();
    const rpc = vi.fn<Rpc>((name) =>
      name === "github-security.prepare"
        ? Promise.resolve({ ok: true, message: "Linked PR #42.", href: "//evil.example/x" })
        : Promise.resolve(
            list([
              alertRow({
                advisoryUrl: "javascript:alert(1)",
                action: "confirm",
                candidates: [
                  work({
                    pr: {
                      number: 42,
                      url: "https://evil.example/pr",
                      state: "open",
                      ci: "passing",
                    },
                  }),
                ],
              }),
            ]),
          ),
    );
    const { root } = mount(
      "fctry-github-security-vulnerabilities",
      { project: { id: "billing" } },
      rpc,
      navigate,
    );
    await vi.waitFor(() => {
      byFocus(root, `act:${KEY}`).click();
    });
    const hrefs = [...root.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    expect(hrefs).toEqual(["https://github.com/acme/billing/security/dependabot/12"]);
    byFocus(root, `do:${KEY}:42`).click();
    await vi.waitFor(() => {
      expect(root.querySelector('[role="status"].note')?.textContent).toBe("Linked PR #42.");
    });
    expect(calls(rpc, "github-security.prepare")).toEqual([
      { project: "billing", number: 12, token: "t1", approach: "link", pull: 42 },
    ]);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("names an incomplete sync, retries one project and sends an unmapped one to the GitHub settings", async () => {
    const navigate = vi.fn<(path: string) => void>();
    const projects = [
      coverage({ state: "incomplete", message: "GitHub stopped after page 2." }),
      coverage({
        id: "storefront",
        name: "Storefront",
        repo: null,
        state: "unmapped",
        syncedAt: null,
      }),
    ];
    const rpc = vi.fn<Rpc>(() => Promise.resolve(list([], projects)));
    const { root } = mount(
      "fctry-github-security-vulnerabilities",
      { project: null },
      rpc,
      navigate,
    );
    await vi.waitFor(() => {
      expect(root.querySelector(".empty h3")?.textContent).toBe("Last sync incomplete");
    });
    expect(root.querySelector(".gaps")?.textContent).toContain("GitHub stopped after page 2.");

    byFocus(root, "retry:billing").click();
    await vi.waitFor(() => {
      expect(calls(rpc, "github-security.list")).toHaveLength(2);
    });
    expect(calls(rpc, "github-security.sync")).toEqual([{ project: "billing" }]);
    expect(calls(rpc, "github-security.list").at(-1)).toEqual({});

    byFocus(root, "settings:storefront").click();
    expect(navigate).toHaveBeenCalledWith("/settings/plugins/github?project=storefront");
  });

  it("explains a disconnected account and keeps Sync now from running", async () => {
    const navigate = vi.fn<(path: string) => void>();
    const rpc = vi.fn<Rpc>(() =>
      Promise.resolve(list([], [coverage({ state: "never", syncedAt: null })], "disconnected")),
    );
    const { root } = mount(
      "fctry-github-security-vulnerabilities",
      { project: { id: "billing" } },
      rpc,
      navigate,
    );
    await vi.waitFor(() => {
      expect(root.querySelector(".empty h3")?.textContent).toBe("Not connected");
    });
    const sync = byText(root, "button", "Sync now");
    expect(sync.getAttribute("aria-disabled")).toBe("true");
    sync.click();
    expect(calls(rpc, "github-security.sync")).toEqual([]);
    byFocus(root, "connector:disconnected").click();
    expect(navigate).toHaveBeenCalledWith("/settings/plugins/github");
  });

  it("syncs the selected project on demand and shows its answer", async () => {
    const rpc = vi.fn<Rpc>((name) =>
      Promise.resolve(
        name === "github-security.sync"
          ? list([alertRow({ package: "fresh-lib" })])
          : list([], [coverage({ state: "never", syncedAt: null })]),
      ),
    );
    const { root } = mount(
      "fctry-github-security-vulnerabilities",
      { project: { id: "billing" } },
      rpc,
    );
    await vi.waitFor(() => {
      expect(root.querySelector(".empty h3")?.textContent).toBe("Not synced yet");
    });
    byText(root, "button", "Sync now").click();
    await vi.waitFor(() => {
      expect(root.querySelector(".group .summary")?.textContent).toContain("npm / fresh-lib");
    });
    expect(calls(rpc, "github-security.sync")).toEqual([{ project: "billing" }]);
  });
});

function changed(id: number, projectId: string): FactoryEvent {
  return {
    id,
    ts: "2026-12-14T09:00:00Z",
    projectId,
    taskId: null,
    type: "plugin.event",
    actor: "plugin:github-security",
    data: { pluginId: "github-security", name: "github-security.changed", data: {}, depth: 0 },
  };
}

describe("the GitHub Security task tab", () => {
  it("does not show unrelated project vulnerabilities on a task tab after a retry", async () => {
    const rpc = vi
      .fn<Rpc>()
      .mockResolvedValueOnce(list([], [coverage({ state: "incomplete" })]))
      .mockResolvedValueOnce(list([alertRow({ package: "unrelated" })]))
      .mockResolvedValueOnce(list([alertRow({ package: "linked-only" })]));
    const task = { id: "X-2", project_id: "billing", updated_at: "2026-12-14T09:00:00Z" };
    const { root } = mount("fctry-github-security-task", { task }, rpc);
    await vi.waitFor(() => {
      byFocus(root, "retry:billing").click();
    });
    await vi.waitFor(() => {
      expect(root.textContent).toContain("linked-only");
    });
    expect(root.textContent).not.toContain("unrelated");
    expect(calls(rpc, "github-security.list").at(-1)).toEqual({ project: "billing", task: "X-2" });
  });

  it("lists vulnerabilities linked to its task and reads them again when the plugin reports a change", async () => {
    const rpc = vi.fn<Rpc>(() =>
      Promise.resolve(
        list([
          alertRow({
            action: "existing",
            work: work({
              id: "F-3",
              process: "core/fix",
              href: "/fix/F-3",
              stage: "review",
              status: "active",
              pr: {
                number: 42,
                url: "https://github.com/acme/billing/pull/42",
                state: "open",
                ci: "passing",
              },
            }),
          }),
        ]),
      ),
    );
    const navigate = vi.fn<(path: string) => void>();
    const task = { id: "F-3", project_id: "billing", updated_at: "2026-12-14T09:00:00Z" };
    const { root } = mount("fctry-github-security-task", { task }, rpc, navigate);
    await vi.waitFor(() => {
      expect(root.querySelector(".next")?.textContent).toContain("F-3 · review");
    });
    expect(root.querySelector(".next button")).toBeNull();
    expect(root.querySelector(".next")?.textContent).toContain("CI passing");
    expect(calls(rpc, "github-security.list")).toEqual([{ project: "billing", task: "F-3" }]);

    window.dispatchEvent(new CustomEvent(FACTORY_EVENT, { detail: changed(2, "storefront") }));
    window.dispatchEvent(new CustomEvent(FACTORY_EVENT, { detail: changed(3, "billing") }));
    await vi.waitFor(() => {
      expect(calls(rpc, "github-security.list")).toHaveLength(2);
    });

    byText(root, "button", "Open the Security view").click();
    expect(navigate).toHaveBeenCalledWith("/views/github-security/vulnerabilities?project=billing");
  });
});
