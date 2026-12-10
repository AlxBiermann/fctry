import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Kv, sentenceCase } from "./Kv.tsx";

afterEach(cleanup);

describe("Kv", () => {
  it("raises the first letter of a lowercase label and leaves capitals alone", () => {
    expect(sentenceCase("project")).toBe("Project");
    expect(sentenceCase("default branch")).toBe("Default branch");
    expect(sentenceCase("PR")).toBe("PR");
    expect(sentenceCase("CI steps")).toBe("CI steps");
    expect(sentenceCase("Started")).toBe("Started");
    expect(sentenceCase("")).toBe("");
  });

  it("renders its keys in sentence case", () => {
    render(
      <Kv
        items={[
          { key: "branch", value: "fctry/b-14", machine: true },
          { key: "PR", value: "#413" },
        ]}
      />,
    );
    const terms = screen.getAllByRole("term").map((term) => term.textContent);
    expect(terms).toEqual(["Branch", "PR"]);
  });
});
