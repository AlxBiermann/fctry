import { correctionReportSchema, correctionSchema, errorRecordSchema } from "@fctry/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { correctionReportFixture, errorsFixture, unclassifiedFixture } from "./fixtures.ts";
import { ImprovePage, orderClasses, sourceTask } from "./ImprovePage.tsx";

afterEach(cleanup);

describe("ImprovePage", () => {
  it("the fixtures parse with the core schemas", () => {
    expect(() => correctionReportSchema.parse(correctionReportFixture)).not.toThrow();
    for (const correction of unclassifiedFixture) correctionSchema.parse(correction);
    for (const error of errorsFixture) errorRecordSchema.parse(error);
  });

  it("lists classes without an enforcer first and leaves out unclassified", () => {
    expect(orderClasses(correctionReportFixture.classes).map((row) => row.class)).toEqual([
      "missing-test",
      "unchecked-input",
      "stale-docs",
    ]);
  });

  it("links the task a correction source names when its area is known", () => {
    expect(sourceTask("task:R-5/review:1/R1-F1")).toEqual({
      taskId: "R-5",
      href: "/review/R-5",
      rest: "/review:1/R1-F1",
    });
    expect(sourceTask("task:F-2")?.href).toBe("/refine/F-2");
    expect(sourceTask("task:DEP-3/human")).toBeNull();
    expect(sourceTask("reviewer said so")).toBeNull();
    render(
      <ImprovePage
        report={{ due: [], classes: [] }}
        unclassified={unclassifiedFixture.slice(0, 1)}
        errors={[]}
        onClassify={() => undefined}
        onResolveError={() => undefined}
      />,
    );
    expect(screen.getByRole("link", { name: "B-14" }).getAttribute("href")).toBe("/build/B-14");
  });

  it("classifies with the typed class, dismisses with dismissed, and refuses a bad class", async () => {
    const onClassify = vi.fn(() => Promise.resolve());
    render(
      <ImprovePage
        report={correctionReportFixture}
        unclassified={unclassifiedFixture.slice(0, 1)}
        errors={[]}
        onClassify={onClassify}
        onResolveError={() => undefined}
      />,
    );
    const input = screen.getByRole("combobox", {
      name: "Class The retry loop swallows the last timeout error instead of reporting it.",
    });
    expect(input.getAttribute("list")).not.toBeNull();
    const suggestions = document.getElementById(input.getAttribute("list") ?? "");
    expect(
      [...(suggestions?.querySelectorAll("option") ?? [])].map((option) => option.value),
    ).toEqual(["missing-test", "unchecked-input", "stale-docs"]);
    fireEvent.change(input, { target: { value: "Missing Test" } });
    fireEvent.click(screen.getByRole("button", { name: "Classify" }));
    expect(screen.getByRole("alert").textContent).toBe(
      "Use a kebab-case class such as missing-test.",
    );
    expect(onClassify).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "missing-test" } });
    fireEvent.click(screen.getByRole("button", { name: "Classify" }));
    await waitFor(() => {
      expect(onClassify).toHaveBeenCalledWith("c-9", "missing-test");
    });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => {
      expect(onClassify).toHaveBeenLastCalledWith("c-9", "dismissed");
    });
  });

  it("expands an error's detail and shows a failed resolve", async () => {
    const onResolveError = vi.fn(() => Promise.reject(new Error("not_found: No error e-4.")));
    render(
      <ImprovePage
        report={{ due: [], classes: [] }}
        unclassified={[]}
        errors={errorsFixture}
        onClassify={() => undefined}
        onResolveError={onResolveError}
      />,
    );
    const toggle = screen.getAllByRole("button", { name: "Show detail" })[0];
    if (toggle === undefined) throw new Error("no detail toggle");
    const detail = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(detail?.hidden).toBe(true);
    fireEvent.click(toggle);
    expect(detail?.hidden).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    // The resolved error has no button; the two open ones do.
    const buttons = screen.getAllByRole("button", { name: "Mark resolved" });
    expect(buttons).toHaveLength(2);
    const [first] = buttons;
    if (first === undefined) throw new Error("no resolve button");
    fireEvent.click(first);
    expect(onResolveError).toHaveBeenCalledWith("e-4");
    const row = toggle.closest("li");
    if (row === null) throw new Error("no row");
    await waitFor(() => {
      expect(within(row).getByRole("alert").textContent).toBe("not_found: No error e-4.");
    });
  });
});
