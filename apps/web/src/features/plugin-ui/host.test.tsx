import type { FactoryEvent } from "@fctry/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FACTORY_EVENT } from "../../lib/events.ts";
import { RpcError } from "../../lib/rpc.ts";
import { el, markdown, onFactoryEvent, pluginRpc } from "./host.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

function event(type: FactoryEvent["type"], id: number): FactoryEvent {
  return {
    id,
    ts: "2026-12-10T12:00:00.000Z",
    projectId: null,
    taskId: null,
    type,
    actor: "system",
    data: { pluginId: "demo", version: "0.1.0" },
  } as FactoryEvent;
}

describe("el", () => {
  it("sets properties, falls back to attributes, and leaves out empty values and children", () => {
    const onclick = vi.fn();
    const button = el(
      "button",
      { className: "button", disabled: true, onclick, "data-variant": "text", title: undefined },
      "Sync",
      null,
      undefined,
      false,
      el("span", null, "now"),
    );
    expect(button.className).toBe("button");
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("data-variant")).toBe("text");
    expect(button.hasAttribute("title")).toBe(false);
    expect(button.textContent).toBe("Syncnow");
    button.click();
    expect(onclick).not.toHaveBeenCalled(); // disabled
    button.disabled = false;
    button.click();
    expect(onclick).toHaveBeenCalledOnce();
  });
});

describe("markdown", () => {
  it("renders Markdown and drops scripts, handlers, javascript: links and remote images", async () => {
    const div = await markdown(
      [
        "# Title",
        "",
        "Some **bold** and [a page](https://example.com/page) and [evil](javascript:alert(1)).",
        "",
        '<script>alert(1)</script><img src="x" onerror="alert(1)">',
        "",
        "![a chart](https://tracker.example/pixel.png)",
        "",
        "| a | b |",
        "| - | - |",
        "| 1 | 2 |",
      ].join("\n"),
    );
    expect(div.className).toBe("md");
    expect(div.querySelector("h1")?.textContent).toBe("Title");
    expect(div.querySelector("strong")?.textContent).toBe("bold");
    const links = [...div.querySelectorAll("a")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["https://example.com/page"]);
    expect(links[0]?.target).toBe("_blank");
    expect(links[0]?.rel).toBe("noreferrer noopener");
    expect(div.textContent).toContain("evil");
    expect(div.querySelector("script")).toBeNull();
    expect(div.querySelector("img")).toBeNull();
    expect(div.querySelector("[onerror]")).toBeNull();
    expect(div.textContent).toContain("a chart");
    expect(div.querySelectorAll("td")).toHaveLength(2);
  });
});

describe("on", () => {
  it("forwards the page's events of one type until it is stopped", () => {
    const seen: number[] = [];
    const stop = onFactoryEvent("plugin.loaded", (received) => seen.push(received.id));
    const all = vi.fn();
    const stopAll = onFactoryEvent("*", all);
    const send = (sent: FactoryEvent) =>
      window.dispatchEvent(new CustomEvent(FACTORY_EVENT, { detail: sent }));
    send(event("plugin.loaded", 1));
    send(event("plugin.error", 2));
    stop();
    send(event("plugin.loaded", 3));
    stopAll();
    send(event("plugin.loaded", 4));
    expect(seen).toEqual([1]);
    expect(all).toHaveBeenCalledTimes(3);
  });
});

describe("rpc", () => {
  it("refuses plugin.approve without asking the daemon and passes other commands on", async () => {
    const fetch = vi.fn(() => Promise.resolve(Response.json({ ok: true, result: { ok: 1 } })));
    vi.stubGlobal("fetch", fetch);
    const refused = pluginRpc("plugin.approve", { id: "other" });
    await expect(refused).rejects.toBeInstanceOf(RpcError);
    await expect(refused).rejects.toMatchObject({ code: "forbidden_actor" });
    expect(fetch).not.toHaveBeenCalled();
    await expect(pluginRpc("demo.status", {})).resolves.toEqual({ ok: 1 });
    expect(fetch).toHaveBeenCalledOnce();
  });
});
