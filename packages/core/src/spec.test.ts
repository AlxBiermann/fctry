import { describe, expect, it } from "vitest";
import { criteriaSection, freezeHash, parseSpec, sha256Hex, withoutCriterion } from "./spec.ts";

const CRITERIA = [
  "- **P1** ok file exists: `test -f ok.txt` exits 0",
  "- **P2** the CLI prints its version: `fctry --version` exits 0 and its output matches `^\\d+\\.\\d+`",
  "- **P3** (screenshot) the board shows six columns",
  "- **P4** (video) a card moves when its stage changes",
  "- **P5** a missing file fails: `test -f nope` exits 1",
].join("\n");

function spec(criteria = CRITERIA, extra = ""): string {
  return `# Demo\n\n## Goal\n\nShip it.\n\n## Scope\n\n\`src/**\` and \`docs/*.md\`, also \`src/**\`.\n\n## Proof criteria\n\n${criteria}\n${extra}`;
}

function problems(markdown: string): string[] {
  const result = parseSpec(markdown);
  return result.ok ? [] : result.problems;
}

describe("parseSpec", () => {
  it("reads every criterion line form", () => {
    const result = parseSpec(spec());
    if (!result.ok) throw new Error(result.problems.join("\n"));
    expect(result.spec.criteria).toEqual([
      {
        id: "P1",
        kind: "command",
        claim: "ok file exists",
        command: "test -f ok.txt",
        expectExit: 0,
        expectOutput: null,
      },
      {
        id: "P2",
        kind: "command",
        claim: "the CLI prints its version",
        command: "fctry --version",
        expectExit: 0,
        expectOutput: "^\\d+\\.\\d+",
      },
      { id: "P3", kind: "screenshot", claim: "the board shows six columns" },
      { id: "P4", kind: "video", claim: "a card moves when its stage changes" },
      {
        id: "P5",
        kind: "command",
        claim: "a missing file fails",
        command: "test -f nope",
        expectExit: 1,
        expectOutput: null,
      },
    ]);
    expect(result.spec.goal).toBe("Ship it.");
    expect(result.spec.scopeGlobs).toEqual(["src/**", "docs/*.md"]);
    expect(result.spec.decisions).toBeNull();
    expect(result.spec.criteriaSection).toBe(CRITERIA);
  });

  it("accepts CRLF endings and the optional sections in order", () => {
    const markdown = spec(
      CRITERIA,
      "\n## Decisions\n\nUse SQLite.\n\n## Glossary\n\nGate: checks.\n",
    );
    const result = parseSpec(markdown.replaceAll("\n", "\r\n"));
    if (!result.ok) throw new Error(result.problems.join("\n"));
    expect(result.spec.decisions).toBe("Use SQLite.");
    expect(result.spec.glossary).toBe("Gate: checks.");
    expect(result.spec.criteriaSection).toBe(CRITERIA);
  });

  it("names each line that is no criterion by its line in the section", () => {
    const markdown = spec(
      "- **P1** ok: `true` exits 0\n- P2 forgot the bold: `true` exits 0\n\n- **P3** (photo) wrong kind\n- **P4** no command exits 0",
    );
    expect(problems(markdown)).toEqual([
      "Proof criteria line 2: - P2 forgot the bold: `true` exits 0",
      "Proof criteria line 4: - **P3** (photo) wrong kind",
      "Proof criteria line 5: - **P4** no command exits 0",
    ]);
  });

  it("refuses a criterion id used twice", () => {
    expect(problems(spec("- **P1** a: `true` exits 0\n- **P1** (video) b"))).toEqual([
      "Proof criteria line 2: P1 is used by an earlier criterion",
    ]);
  });

  it("ignores unknown sections wherever they stand", () => {
    const markdown = `## Notes\n\nn\n\n${spec(CRITERIA, "\n## Rollout\n\n- not a criterion\n\n## Decisions\n\nd")}`;
    const result = parseSpec(markdown);
    if (!result.ok) throw new Error(result.problems.join("\n"));
    expect(result.spec.criteria.map((c) => c.id)).toEqual(["P1", "P2", "P3", "P4", "P5"]);
    expect(result.spec.decisions).toBe("d");
  });

  it("refuses missing, repeated and misordered required sections", () => {
    expect(problems("## Goal\n\nx\n\n## Proof criteria\n\n- **P1** (video) v")).toEqual([
      "Missing section: ## Scope",
    ]);
    expect(problems(spec(CRITERIA, "\n## Goal\n\nagain"))).toContain(
      "Section ## Goal appears twice",
    );
    expect(
      problems("## Scope\n\ns\n\n## Goal\n\ng\n\n## Proof criteria\n\n- **P1** (video) v"),
    ).toEqual(["Sections must be in the order ## Goal, ## Scope, ## Proof criteria"]);
  });

  it("is not valid without a Goal text or without a criterion", () => {
    expect(problems("## Goal\n\n## Scope\n\ns\n\n## Proof criteria\n\n- **P1** (video) v")).toEqual(
      ["Goal is empty"],
    );
    expect(problems(spec(""))).toEqual(["Proof criteria has no criterion"]);
  });
});

describe("criteriaSection and freezeHash", () => {
  it("hashes the trimmed LF criteria section the same whatever the line endings", () => {
    const section = criteriaSection(spec());
    expect(section).toBe(CRITERIA);
    const crlf = criteriaSection(spec().replaceAll("\n", "\r\n"));
    expect(freezeHash(crlf ?? "")).toBe(freezeHash(CRITERIA));
    expect(freezeHash(`\n\n${CRITERIA}\n  `)).toBe(sha256Hex(CRITERIA));
    expect(freezeHash(CRITERIA.replace("exits 1", "exits 2"))).not.toBe(freezeHash(CRITERIA));
  });

  it("is null without a criteria section", () => {
    expect(criteriaSection("## Goal\n\ng")).toBeNull();
  });
});

describe("withoutCriterion", () => {
  it("removes the indentation accepted at the start of the criteria section", () => {
    const markdown = spec(`   ${CRITERIA}`);
    expect(parseSpec(markdown).ok).toBe(true);
    expect(withoutCriterion(markdown, "P1")).toBe(spec(CRITERIA.slice(CRITERIA.indexOf("\n") + 1)));
  });

  it("drops only the criterion's line, keeping the other ids and every line ending", () => {
    const crlf = spec().replaceAll("\n", "\r\n");
    const result = withoutCriterion(crlf, "P3");
    expect(result).toBe(crlf.replace("- **P3** (screenshot) the board shows six columns\r\n", ""));
    const parsed = parseSpec(result ?? "");
    if (!parsed.ok) throw new Error(parsed.problems.join("\n"));
    expect(parsed.spec.criteria.map((criterion) => criterion.id)).toEqual(["P1", "P2", "P4", "P5"]);
  });

  it("looks only in the Proof criteria section", () => {
    const decision = "- **P9** a decision: `true` exits 0";
    const markdown = spec(CRITERIA, `\n## Decisions\n\n${decision}\n`);
    expect(withoutCriterion(markdown, "P9")).toBeNull();
    expect(withoutCriterion(markdown, "P5")).toBe(
      markdown.replace("- **P5** a missing file fails: `test -f nope` exits 1\n", ""),
    );
  });
});

describe("sha256Hex", () => {
  it.each([
    ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
    ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
    [
      "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    ],
    ["Grüße 🚀 ✔", "543559bc02f0f660bb51475da1061bc453d66ee7173cc9ec571d0944f6b0e4cc"],
    ["a".repeat(1000), "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3"],
  ])("matches Node's digest for %j", (text, digest) => {
    expect(sha256Hex(text)).toBe(digest);
  });
});
