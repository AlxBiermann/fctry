import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { CORE_PLUGIN_DIR } from "../tasks/test-helpers.ts";

interface Format {
  parseMap(text: string): {
    title: string;
    markdown: string;
    covers: string[];
    status: "draft" | "stale" | "verified" | null;
    lastVerified: string | null;
    problems: string[];
  };
  markVerified(text: string, date: string): string;
}

let format: Format;
beforeAll(async () => {
  // The shipped JS plugin lives outside the engine's TypeScript project.
  const file = join(dirname(CORE_PLUGIN_DIR), "feature-map", "format.mjs");
  format = (await import(pathToFileURL(file).href)) as Format;
});

const HEADER = `---
covers:
  - "packages/core/src/feature-map*"
  - "packages/cli/src/map/**"
last_verified: 2026-12-06
status: verified
---
`;
const BODY = `
# map drift

## Sub-features

- Reports a changed source file if its feature map did not change.

## How to get to it (user POV)

Run \`aletha map drift --base origin/main\` to list stale maps.

## Driving it with the CLI harness

Run \`node .agents/skills/verify-aletha/scripts/drive.mjs map-drift\` on a fixture repo.
Expect exit 1 and the path of the changed file.

## Gotchas

Only committed changes count.
`;
const MAP = HEADER + BODY;

describe("feature map format", () => {
  it("reads a CLI feature map without reformatting its Markdown", () => {
    expect(format.parseMap(MAP)).toEqual({
      title: "map drift",
      markdown: BODY,
      covers: ["packages/core/src/feature-map*", "packages/cli/src/map/**"],
      status: "verified",
      lastVerified: "2026-12-06",
      problems: [],
    });
  });

  it("allows an untitled draft, a custom harness, comments and simple flow lists", () => {
    const text = `---
covers: ['.agents/verify-*/**/run?.js', src/**/*.ts] # source and harness
status: 'draft'
last_verified: null
---
${BODY.replace("# map drift", "").replace("the CLI harness", "Playwright")}`;
    expect(format.parseMap(text)).toMatchObject({
      title: "",
      covers: [".agents/verify-*/**/run?.js", "src/**/*.ts"],
      status: "draft",
      lastVerified: null,
      problems: [],
    });
  });

  it.each<[string, RegExp]>([
    [BODY, /line 1: .*frontmatter/],
    [HEADER.slice(0, -4) + BODY, /line 1: .*close frontmatter/],
    [MAP.replace("status: verified", ""), /line 1: .*missing.*status/],
    [
      MAP.replace("status: verified", "status: stale\nstatus: draft"),
      /line 7: .*duplicate.*status/,
    ],
    [MAP.replace("status: verified", "  status: draft"), /line 6: .*top-level/],
    [MAP.replace("status: verified", "status: unknown"), /line 6: .*status/],
    [MAP.replace("covers:", "covers: []"), /line 2: .*covers/],
    [MAP.replace("covers:", "covers: src/*.js"), /line 2: .*covers/],
    [MAP.replace('map/**"', 'map/**" extra'), /line 4: .*covers/],
    [MAP.replace("## Sub-features", ""), /line 15: .*missing section.*Sub-features/],
    [MAP.replace(/- Reports .*/, ""), /line 11: .*empty section.*Sub-features/],
    [MAP.replace("## Gotchas", "## Driving it with Puppeteer"), /duplicate section.*Driving it/],
    [MAP.replace("## Gotchas", "## Extras"), /unexpected section.*Extras/],
    [
      MAP.replace("## Sub-features", "## Gotchas").replace(
        "## Gotchas\n\nOnly",
        "## Sub-features\n\nOnly",
      ),
      /out of order/,
    ],
  ])("reports malformed input %# with a location", (text, finding) => {
    expect(format.parseMap(text).problems.join("\n")).toMatch(finding);
  });

  it("skips inline code and matching fenced blocks but not placeholders after them", () => {
    const example = `\`\`echo \`TODO\` <dir>\`\` and \`<dir>\` are examples. See <https://example.com>.
~~~~md
## Gotchas
~~~
TBD
~~~~
\`\`\`sh
# example
run <id>
\`\`\``;
    const text = HEADER + example + BODY;
    expect(format.parseMap(text)).toMatchObject({ title: "map drift", problems: [] });
    for (const token of ["TODO", "TBD", "<command>"]) {
      expect(format.parseMap(`${text}${token}\n`).problems.join("\n")).toContain(
        `line ${String(text.split("\n").length)}: remove placeholder ${token}`,
      );
    }
  });

  it.each([
    "",
    "/src/*.js",
    "C:/src/*.js",
    "src\\*.js",
    "src//*.js",
    "./src/*.js",
    "src/../*.js",
    "src/\0*.js",
    "src/{a,b}.js",
    "src/[ab].js",
    "src/!(test)",
    "src/a**b",
    "**/x/**/y/**/z",
    "src/" + "*a".repeat(32),
    "x".repeat(513),
  ])("rejects unsafe or unsupported pattern %j at its list item", (glob) => {
    const text = MAP.replace("packages/core/src/feature-map*", glob);
    const result = format.parseMap(text);
    expect(result.problems.join("\n")).toMatch(/line 3: .*covers/);
    expect(result.covers).toEqual(["packages/cli/src/map/**"]);
  });

  it.each(["2025-02-29", "2026-04-31", "2026-1-01", "2026-12-32", "null", ""])(
    "requires a calendar date, not %j, on both stale and verified maps",
    (raw) => {
      const text = MAP.replace("2026-12-06", raw);
      for (const source of [text, text.replace("verified\n", "stale\n")]) {
        expect(format.parseMap(source).problems.join("\n")).toMatch(/line 5: .*last_verified/);
      }
      expect(() => format.markVerified(MAP, raw)).toThrow(/date/);
    },
  );
});

describe("markVerified", () => {
  it("changes only the two values, preserving quotes, comments, line endings and body examples", () => {
    const header = `---
status:  'draft'   # status: stale
covers: # implementation
  - 'packages/cli/**' # commands
last_verified: "null"
---
`.replaceAll("\n", "\r\n");
    const body = `${BODY}\n---\nstatus: draft\nlast_verified: null\n---`;
    const result = format.markVerified(header + body, "2024-02-29");
    expect(result).toBe(header.replace("draft", "verified").replace("null", "2024-02-29") + body);
    expect(format.parseMap(result)).toMatchObject({
      status: "verified",
      lastVerified: "2024-02-29",
      markdown: body,
      problems: [],
    });
  });

  it("refuses ambiguous or incomplete maps rather than editing a body example", () => {
    const duplicate = MAP.replace("status:", "status: stale\nstatus:");
    const missing = MAP.replace("status: verified", "") + "status: draft\n";
    for (const text of [duplicate, missing, HEADER]) {
      expect(() => format.markVerified(text, "2026-12-18")).toThrow(/line/);
    }
  });
});
