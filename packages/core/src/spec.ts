import { SPEC_OPTIONAL_SECTIONS, SPEC_REQUIRED_SECTIONS } from "./schemas/spec.ts";
import type { ParsedSpec, ProofCriterion, SpecParseResult } from "./schemas/spec.ts";

/** Every section a spec may have, in the order it must have them. */
const SECTION_ORDER: readonly string[] = [...SPEC_REQUIRED_SECTIONS, ...SPEC_OPTIONAL_SECTIONS];

const VISUAL_LINE = /^- \*\*(P[1-9]\d*)\*\* \((screenshot|video)\) (\S.*)$/;
const COMMAND_LINE =
  /^- \*\*(P[1-9]\d*)\*\* (\S.*?): `([^`]+)` exits (\d+)(?: and its output matches `(.+)`)?$/;
const INLINE_CODE = /`([^`]+)`/g;

interface Section {
  name: string;
  body: string;
}

/** `text` with CRLF and lone CR line endings turned into LF. */
function toLf(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** The name of a `## ` section heading; null for any other line (`###` included). */
function headingName(line: string): string | null {
  if (line.startsWith("###")) return null;
  return /^##\s+(.*?)\s*#*\s*$/.exec(line)?.[1] ?? null;
}

/** The `## ` sections of `markdown` in file order; text before the first one is ignored. */
function splitSections(markdown: string): Section[] {
  const sections: { name: string; lines: string[] }[] = [];
  for (const line of toLf(markdown).split("\n")) {
    const name = headingName(line);
    if (name !== null) {
      sections.push({ name, lines: [] });
    } else {
      sections.at(-1)?.lines.push(line);
    }
  }
  return sections.map(({ name, lines }) => ({ name, body: lines.join("\n") }));
}

/**
 * The body of `## Proof criteria` with LF endings, trimmed: the text `spec.freeze` hashes. Null
 * when the spec has no such section.
 */
export function criteriaSection(markdown: string): string | null {
  const section = splitSections(markdown).find((candidate) => candidate.name === "Proof criteria");
  return section === undefined ? null : section.body.trim();
}

/** One line of `## Proof criteria` as a criterion; null when it matches no line form. */
function parseCriterion(line: string): ProofCriterion | null {
  const visual = VISUAL_LINE.exec(line);
  if (visual !== null) {
    const [, id = "", kind, claim = ""] = visual;
    return kind === "video" ? { id, kind: "video", claim } : { id, kind: "screenshot", claim };
  }
  const command = COMMAND_LINE.exec(line);
  if (command === null) return null;
  const [, id = "", claim = "", run = "", exit = "0", output] = command;
  return {
    id,
    kind: "command",
    claim,
    command: run,
    expectExit: Number(exit),
    expectOutput: output ?? null,
  };
}

/**
 * `markdown` without the line of criterion `id` in its `## Proof criteria` section. Every other
 * line, its ending included, stays as it was, so the other criteria keep their ids. Null when the
 * section has no criterion `id`.
 */
export function withoutCriterion(markdown: string, id: string): string | null {
  // Each line keeps its own ending (LF, CRLF or a lone CR), so joining them gives the text back.
  const lines = markdown.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
  let inCriteria = false;
  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/\r?\n$|\r$/, "");
    const name = headingName(line);
    if (name !== null) {
      inCriteria = name === "Proof criteria";
    } else if (inCriteria && parseCriterion(line.trim())?.id === id) {
      lines.splice(index, 1);
      return lines.join("");
    }
  }
  return null;
}

/** The criteria of a criteria section, and a problem per line that is no criterion. */
function parseCriteria(body: string): { criteria: ProofCriterion[]; problems: string[] } {
  const criteria: ProofCriterion[] = [];
  const problems: string[] = [];
  body.split("\n").forEach((raw, index) => {
    const line = raw.trimEnd();
    if (line.trim() === "") return;
    const criterion = parseCriterion(line);
    if (criterion === null) {
      problems.push(`Proof criteria line ${String(index + 1)}: ${line}`);
      return;
    }
    if (criteria.some((earlier) => earlier.id === criterion.id)) {
      problems.push(
        `Proof criteria line ${String(index + 1)}: ${criterion.id} is used by an earlier criterion`,
      );
      return;
    }
    criteria.push(criterion);
  });
  return { criteria, problems };
}

/**
 * The section problems: a known section repeated, a required one missing, or the required ones
 * out of order. Other `##` sections are allowed anywhere and ignored.
 */
function sectionProblems(sections: readonly Section[]): string[] {
  const problems: string[] = [];
  const names = sections.map((section) => section.name);
  names.forEach((name, index) => {
    if (SECTION_ORDER.includes(name) && names.indexOf(name) !== index) {
      problems.push(`Section ## ${name} appears twice`);
    }
  });
  for (const name of SPEC_REQUIRED_SECTIONS) {
    if (!names.includes(name)) problems.push(`Missing section: ## ${name}`);
  }
  const required: readonly string[] = SPEC_REQUIRED_SECTIONS;
  const present = names.filter((name) => required.includes(name));
  const inOrder = present.every(
    (name, index) =>
      index === 0 || required.indexOf(present[index - 1] ?? "") <= required.indexOf(name),
  );
  if (!inOrder) {
    problems.push(`Sections must be in the order ${required.map((n) => `## ${n}`).join(", ")}`);
  }
  return problems;
}

/** The distinct inline-code spans of `## Scope`: the path globs it names. */
function scopeGlobs(scope: string): string[] {
  const globs = [...scope.matchAll(INLINE_CODE)].map((match) => (match[1] ?? "").trim());
  return [...new Set(globs.filter((glob) => glob !== ""))];
}

/**
 * Parses a spec. Accepted only when the sections are `## Goal`, `## Scope`, `## Proof criteria`
 * and optionally `## Decisions`, `## Glossary`, in that order, the Goal is not empty, and every
 * non-blank line of `## Proof criteria` is a criterion with a unique id, at least one. So an
 * accepted spec is what `spec.valid` asks for.
 */
export function parseSpec(markdown: string): SpecParseResult {
  const sections = splitSections(markdown);
  const problems = sectionProblems(sections);
  const body = (name: string): string | null =>
    sections.find((section) => section.name === name)?.body.trim() ?? null;
  const goal = body("Goal");
  if (goal === "") problems.push("Goal is empty");
  const criteriaBody = body("Proof criteria");
  const { criteria, problems: lineProblems } = parseCriteria(criteriaBody ?? "");
  problems.push(...lineProblems);
  if (criteriaBody !== null && lineProblems.length === 0 && criteria.length === 0) {
    problems.push("Proof criteria has no criterion");
  }
  if (problems.length > 0) return { ok: false, problems };
  const scope = body("Scope") ?? "";
  const spec: ParsedSpec = {
    goal: goal ?? "",
    scope,
    scopeGlobs: scopeGlobs(scope),
    criteria,
    decisions: body("Decisions"),
    glossary: body("Glossary"),
    criteriaSection: criteriaBody ?? "",
  };
  return { ok: true, spec };
}

/** The hash `spec.freeze` stores: sha256 of the criteria section, LF endings, trimmed. */
export function freezeHash(criteria: string): string {
  return sha256Hex(toLf(criteria).trim());
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** `text` as UTF-8 bytes (core runs without `TextEncoder` typings). */
function utf8(text: string): number[] {
  const bytes: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 63),
        0x80 | ((code >> 6) & 63),
        0x80 | (code & 63),
      );
    }
  }
  return bytes;
}

/** The sha256 of `text` (UTF-8) as lower-case hex, the same digest as Node's `crypto`. */
export function sha256Hex(text: string): string {
  const bytes = utf8(text);
  const bitLength = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const high = Math.floor(bitLength / 0x100000000);
  for (const word of [high, bitLength >>> 0]) {
    bytes.push((word >>> 24) & 255, (word >>> 16) & 255, (word >>> 8) & 255, word & 255);
  }
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const at = offset + i * 4;
      w[i] =
        ((bytes[at] ?? 0) << 24) |
        ((bytes[at + 1] ?? 0) << 16) |
        ((bytes[at + 2] ?? 0) << 8) |
        (bytes[at + 3] ?? 0);
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = (w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1;
    }
    let [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, hh = 0] = h;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + (K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, hh].forEach((value, i) => {
      h[i] = (h[i] ?? 0) + value;
    });
  }
  return [...h].map((word) => word.toString(16).padStart(8, "0")).join("");
}
