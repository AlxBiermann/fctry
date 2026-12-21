import { afterEach, describe, expect, it, vi } from "vitest";
import "../../../../../plugins/feature-map/ui.mjs";
import { errorText, RpcError } from "../../lib/rpc.ts";
import { el, markdown, onFactoryEvent, type PluginFctry } from "./host.ts";

const billing = { id: "billing", name: "Billing" };
const shop = { id: "shop", name: "Shop" };
const receipt = {
  key: "verify-web/receipt",
  title: "Print a receipt",
  path: ".agents/skills/verify-web/features/receipt.md",
  status: "verified",
  lastVerified: "2026-03-01",
  covers: ["src/receipt/**", "src/order.ts"],
  fileCount: 2,
  affected: false,
  changed: [],
  problems: [],
};
const detail = {
  ...receipt,
  markdown: "## Gotchas\n\nUse **print preview**.\n\n<script>bad()</script>",
  files: ["src/receipt/print.ts", "src/order.ts"],
  command: "node .agents/skills/verify-web/scripts/drive.mjs receipt",
};
const refund = {
  ...receipt,
  key: "verify-api/refund",
  title: "Refund an item",
  path: ".agents/skills/verify-api/features/refund.md",
  status: "draft",
  lastVerified: null,
  covers: ["src/refund.ts", "src/order.ts"],
};
const listing = {
  project: billing.id,
  mode: "auto",
  checkpoint: null,
  features: [receipt, refund],
  problems: [],
  coverage: { total: 10, covered: 3 },
  uncovered: [],
};

type Rpc = PluginFctry["rpc"];
type Scope = { project: typeof billing | null } | { task: { id: string; updated_at: string } };

function mount(scope: Scope, rpc: Rpc, render = markdown) {
  const tag = "task" in scope ? "fctry-feature-map-task" : "fctry-feature-map-overview";
  const element = document.createElement(tag) as HTMLElement & {
    project: unknown;
    task: unknown;
    fctry: PluginFctry;
  };
  const navigate = vi.fn();
  const host: PluginFctry = {
    rpc,
    navigate,
    styles: new CSSStyleSheet(),
    theme: "paper",
    el,
    markdown: render,
    on: onFactoryEvent,
    errorText,
  };
  document.body.append(element);
  Object.assign(element, scope, { fctry: host });
  const root = element.shadowRoot;
  if (root === null) throw new Error("Missing shadow root");
  return { element, root, host, navigate };
}

function button(root: ShadowRoot, text: string) {
  for (const node of root.querySelectorAll("button")) {
    if (node.textContent.includes(text) && node.closest("[hidden]") === null) return node;
  }
  throw new Error(`Missing button: ${text}`);
}

function select(root: ShadowRoot, name: string, value: string) {
  const field = root.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`);
  if (field === null) throw new Error(`Missing select: ${name}`);
  field.value = value;
  field.dispatchEvent(new Event("change"));
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("Feature map", () => {
  it("waits for a local project choice and ignores its answer after a sidebar switch", async () => {
    const late = Promise.withResolvers<unknown>();
    const rpc = vi
      .fn<Rpc>()
      .mockResolvedValueOnce([billing, shop])
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce({ ...listing, project: shop.id, features: [refund] });
    const { element, root } = mount({ project: null }, rpc);
    await vi.waitFor(() => {
      expect(root.querySelector("select")?.textContent).toContain(shop.name);
    });
    expect(rpc.mock.calls).toEqual([["project.list", {}]]);
    select(root, "Project", billing.id);
    expect(rpc).toHaveBeenLastCalledWith("feature-map.list", { project: billing.id });
    element.project = shop;
    await vi.waitFor(() => {
      expect(root.textContent).toContain(refund.title);
    });
    late.resolve(listing);
    await late.promise;
    expect(root.textContent).not.toContain(receipt.title);
    expect(root.querySelector('select[aria-label="Project"]')).toBeNull();
    expect(rpc).toHaveBeenLastCalledWith("feature-map.list", { project: shop.id });
  });

  it("filters by glob and status without rescanning, and opens a read-only feature", async () => {
    const rpc = vi.fn<Rpc>().mockResolvedValueOnce(listing).mockResolvedValueOnce(detail);
    const { root, element, host } = mount({ project: billing }, rpc);
    await vi.waitFor(() => {
      expect(root.textContent).toContain("3 of 10 files mapped");
    });
    const row = button(root, receipt.title);
    expect(row.textContent).toContain("Verified");
    expect(row.textContent).toContain(receipt.lastVerified);
    expect(row.textContent).toContain("2 files from 2 globs");
    const search = root.querySelector("input");
    if (search === null) throw new Error("Missing search");
    search.focus();
    search.value = "SRC/RECEIPT";
    search.dispatchEvent(new Event("input"));
    element.project = { ...billing };
    element.fctry = { ...host, theme: "ink", styles: new CSSStyleSheet() };
    expect(root.activeElement).toBe(search);
    expect(root.textContent).toContain("1 of 2 features");
    select(root, "Feature status", "draft");
    expect(row.closest("[hidden]")).not.toBeNull();
    expect(root.textContent).toContain("No features match");
    select(root, "Feature status", "verified");
    expect(row.closest("[hidden]")).toBeNull();
    expect(rpc).toHaveBeenCalledOnce();
    row.click();
    await vi.waitFor(() => {
      expect(root.querySelector(".md strong")?.textContent).toBe("print preview");
    });
    expect(root.querySelector("script")).toBeNull();
    expect(root.textContent).toContain(receipt.path);
    expect(root.textContent).toContain(detail.command);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    const files = root.querySelector("details");
    if (files === null) throw new Error("Missing file list");
    files.open = true;
    files.dispatchEvent(new Event("toggle"));
    expect(files.textContent).toContain("src/receipt/print.ts");
    row.click();
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(root.textContent).not.toContain(detail.command);
    expect(rpc.mock.calls).toEqual([
      ["feature-map.list", { project: billing.id }],
      ["feature-map.get", { project: billing.id, key: receipt.key }],
    ]);
  });

  it("drops a late disclosure even when the new checkout has the same feature key", async () => {
    const delayed = Promise.withResolvers<HTMLDivElement>();
    const render = vi.fn(markdown).mockReturnValueOnce(delayed.promise);
    const rpc = vi
      .fn<Rpc>()
      .mockResolvedValueOnce(listing)
      .mockResolvedValueOnce(detail)
      .mockResolvedValueOnce({ ...listing, project: shop.id })
      .mockResolvedValueOnce({ ...detail, markdown: "Shop receipt" });
    const { root, element } = mount({ project: billing }, rpc, render);
    await vi.waitFor(() => {
      button(root, receipt.title).click();
    });
    await vi.waitFor(() => {
      expect(render).toHaveBeenCalledOnce();
    });
    element.project = shop;
    await vi.waitFor(() => {
      button(root, receipt.title).click();
    });
    await vi.waitFor(() => {
      expect(root.textContent).toContain("Shop receipt");
    });
    delayed.resolve(el("div", {}, "Private billing details"));
    await delayed.promise;
    expect(root.textContent).not.toContain("Private billing details");
    expect(root.textContent).toContain("Shop receipt");
  });

  it("shows the refusal and lets the reader refresh an empty checkout", async () => {
    const rpc = vi
      .fn<Rpc>()
      .mockRejectedValueOnce(
        new RpcError("conflict", "Cannot read checkout.", ["Worktree missing."]),
      )
      .mockResolvedValueOnce({ ...listing, features: [], coverage: { total: 0, covered: 0 } })
      .mockResolvedValueOnce(listing);
    const { root } = mount({ project: billing }, rpc);
    await vi.waitFor(() => {
      expect(root.querySelector('[role="alert"]')?.textContent).toContain("Worktree missing.");
    });
    button(root, "Refresh").click();
    await vi.waitFor(() => {
      expect(root.textContent).toContain("/fctry:feature-map");
    });
    expect(root.textContent).not.toContain("Cannot read checkout.");
    button(root, "Refresh").click();
    await vi.waitFor(() => {
      expect(root.textContent).toContain(receipt.title);
    });
  });

  it("opens a mapping task and shows the saved range and a no-op on later updates", async () => {
    const checkpoint = { createdCommit: "a".repeat(40), lastCommit: "b".repeat(40) };
    const rpc = vi
      .fn<Rpc>()
      .mockResolvedValueOnce({ ...listing, features: [] })
      .mockResolvedValueOnce({ id: "B-1" })
      .mockResolvedValueOnce({ ...listing, checkpoint })
      .mockResolvedValueOnce({ current: true });
    const { root, navigate } = mount({ project: billing }, rpc);
    await vi.waitFor(() => {
      expect(root.textContent).toContain("/fctry:feature-map create billing");
    });
    button(root, "Create feature map").click();
    await vi.waitFor(() => {
      expect(navigate).toHaveBeenCalledWith("/build/B-1");
    });
    button(root, "Refresh").click();
    await vi.waitFor(() => {
      expect(root.textContent).toContain("/fctry:feature-map update billing");
    });
    expect(root.textContent).toContain("Created at aaaaaaaaaaaa. Mapped through bbbbbbbbbbbb.");
    button(root, "Update feature map").click();
    await vi.waitFor(() => {
      expect(root.textContent).toContain("No source changes");
    });
    expect(navigate).toHaveBeenCalledOnce();
  });

  it("does not navigate to a late mapping task after switching projects", async () => {
    const late = Promise.withResolvers<unknown>();
    const rpc = vi
      .fn<Rpc>()
      .mockResolvedValueOnce(listing)
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce({ ...listing, project: shop.id });
    const { element, root, navigate } = mount({ project: billing }, rpc);
    await vi.waitFor(() => {
      expect(root.textContent).toContain("Create feature map");
    });
    button(root, "Create feature map").click();
    element.project = shop;
    await vi.waitFor(() => {
      expect(root.textContent).toContain("/fctry:feature-map create shop");
    });
    late.resolve({ id: "B-1" });
    await late.promise;
    expect(navigate).not.toHaveBeenCalled();
  });

  it("limits task results to affected features, their changed files and uncovered paths", async () => {
    const task = { id: "B-14", updated_at: "2026-03-02T00:00:00Z" };
    const touched = {
      ...detail,
      affected: true,
      status: "stale",
      changed: ["src/receipt/print.ts", "src/receipt/size.ts"],
      problems: ["Driver missing."],
    };
    const rpc = vi
      .fn<Rpc>()
      .mockResolvedValueOnce({
        ...listing,
        features: [touched, refund],
        problems: ["Missing verification skill."],
        uncovered: ["src/unmapped.ts"],
      })
      .mockResolvedValueOnce(touched)
      .mockResolvedValueOnce(listing);
    const { root, element } = mount({ task }, rpc);
    await vi.waitFor(() => {
      expect(root.textContent).toContain("src/unmapped.ts");
    });
    expect(root.textContent).toContain("Missing verification skill.");
    expect(root.textContent).toContain("Driver missing.");
    expect(root.textContent).not.toContain(refund.title);
    const row = button(root, receipt.title);
    expect(row.textContent).toContain("Stale");
    row.click();
    await vi.waitFor(() => {
      expect(root.textContent).toContain("src/receipt/size.ts");
    });
    expect(rpc.mock.calls).toEqual([
      ["feature-map.list", { task: task.id }],
      ["feature-map.get", { task: task.id, key: receipt.key }],
    ]);
    element.task = { ...task, updated_at: "2026-03-02T01:00:00Z" };
    await vi.waitFor(() => {
      expect(root.textContent).toContain("No mapped features are affected");
    });
    expect(root.textContent).not.toContain("src/unmapped.ts");
    expect(root.textContent).not.toContain(detail.command);
  });
});
