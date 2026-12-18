// @ts-check
/**
 * The feature-map subset of Markdown and YAML. Read the source, not a rendered document: findings
 * name lines in the file, and verifying a map must leave even its comments and line endings alone.
 * @typedef {'draft' | 'stale' | 'verified'} Status
 * @typedef {(line: number, message: string) => void} Report
 */

const SECTIONS = ["Sub-features", "How to get to it (user POV)", "Driving it with …", "Gotchas"];
const PLACEHOLDER = /\b(?:TODO|TBD)\b|<(?!https?:\/\/)[A-Za-z][^<>`]*>/;

/** @param {string} value */
function isDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

/**
 * Only *, ? and whole-segment **. Bound the work a pattern can ask of the glob matcher, including
 * backtracking within a single filename and the number of ways to split a path across globstars.
 * @param {string} glob
 */
function validGlob(glob) {
  if (
    glob.length > 512 ||
    glob.trim() !== glob ||
    /^[!#~]|[\p{Cc}\\:[\]{}<>|]|[?*+@!]\(/u.test(glob)
  ) {
    return false;
  }
  let globstars = 0;
  for (const part of glob.split("/")) {
    if (!part || part === "." || part === "..") return false;
    if (part === "**") {
      if (++globstars > 2) return false;
    } else if (part.includes("**") || (part.match(/\*/g)?.length ?? 0) > 3) return false;
  }
  return true;
}

/** Simple scalars only; a trailing comment must be separated by whitespace. @param {string} raw */
function scalar(raw) {
  const match = /^(?:"([^"]*)"|'([^']*)'|([^\s'"#]+))(?:[ \t]+#.*)?$/.exec(raw);
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? "";
}

/** @param {string[]} lines Includes the opening delimiter. @param {Report} report */
function frontmatter(lines, report) {
  /** @type {Status | null} */
  let status = null;
  /** @type {string | null} */
  let lastVerified = null;
  /** @type {string[]} */
  const covers = [];
  /** @type {Map<string, number>} */
  const keys = new Map();
  let inList = false;
  /** @type {string | undefined} */
  let indent;
  let nullDate = false;

  /** @param {string} raw @param {number} line */
  function cover(raw, line) {
    const glob = scalar(raw);
    if (!validGlob(glob)) {
      report(line, "covers: expected a repo-relative POSIX path or glob (*, ?, ** as a segment)");
    } else covers.push(glob);
  }

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]?.trimEnd() ?? "";
    if (!line || /^\s*#/.test(line)) continue;
    const number = i + 1;
    const placeholder = PLACEHOLDER.exec(line);
    if (placeholder) report(number, `remove placeholder ${placeholder[0]}`);
    const item = inList && /^( *)-(?:[ \t]+(.*))?$/.exec(line);
    if (item) {
      indent ??= item[1];
      if (item[1] !== indent) report(number, "align covers list items at the same indentation");
      cover(item[2] ?? "", number);
      continue;
    }
    inList = false;
    const entry = /^([\w-]+):(?:[ \t]+(.*))?$/.exec(line);
    if (!entry?.[1]) {
      report(number, "expected a top-level key: value or a covers list item");
      continue;
    }
    const key = entry[1];
    if (keys.has(key)) {
      report(number, `duplicate ${key} key (first at line ${keys.get(key)})`);
      continue;
    }
    keys.set(key, number);
    const raw = entry[2] ?? "";
    if (key === "covers") {
      if (!raw || raw.startsWith("#")) {
        inList = true;
        continue;
      }
      const flow = /^\[([^\]]*)\](?:[ \t]+#.*)?$/.exec(raw)?.[1];
      if (flow === undefined || /(?:^|\s)#/.test(flow)) {
        report(number, "covers: expected a block list or [glob, glob] without inner comments");
      } else if (flow.trim()) {
        for (const part of flow.split(",")) cover(part.trim(), number);
      }
      continue;
    }
    const value = scalar(raw);
    if (key === "status") {
      if (value === "draft" || value === "stale" || value === "verified") status = value;
      else report(number, "status: expected draft, stale or verified");
    } else if (key === "last_verified") {
      if (isDate(value)) lastVerified = value;
      else if (value === "null") nullDate = true;
      else report(number, "last_verified: expected YYYY-MM-DD or null for a draft");
    } else report(number, `unexpected frontmatter key ${key}`);
  }
  for (const key of ["covers", "last_verified", "status"]) {
    if (!keys.has(key)) report(1, `missing frontmatter key ${key}`);
  }
  const coversLine = keys.get("covers");
  if (coversLine && !covers.length) report(coversLine, "covers must not be empty");
  if (nullDate && status !== "draft") {
    report(keys.get("last_verified") ?? 1, "last_verified: only a draft may use null");
  }
  return { covers, status, lastVerified };
}

/** @param {string} markdown @param {number} start @param {Report} report */
function body(markdown, start, report) {
  /** @type {Map<number, number>} First line of each required section. */
  const seen = new Map();
  let title = "";
  let previous = -1;
  /** @type {{line: number, name: string} | undefined} */
  let empty;
  let fence = "";
  let opened = 0;
  let number = start - 1;
  for (const line of markdown.split(/\r?\n/)) {
    number++;
    if (!line.trim()) continue;
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark?.startsWith(fence) && mark === line.trim()) fence = "";
      else empty = undefined;
      continue;
    }
    if (mark) {
      fence = mark;
      opened = number;
      continue;
    }
    if (PLACEHOLDER.test(line)) {
      const prose = line.replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, " ");
      const placeholder = PLACEHOLDER.exec(prose);
      if (placeholder) report(number, `remove placeholder ${placeholder[0]}`);
    }
    if (!title) title = /^ {0,3}#[ \t]+(.+)/.exec(line)?.[1]?.trim() ?? "";
    const heading = /^ {0,3}##(?:[ \t]+|$)/.exec(line);
    if (!heading) {
      empty = undefined;
      continue;
    }
    if (empty) report(empty.line, `empty section ## ${empty.name}`);
    const name = line.slice(heading[0].length).trimEnd();
    empty = { line: number, name };
    const index = /^Driving it with \S/.test(name) ? 2 : SECTIONS.indexOf(name);
    if (index < 0) report(number, `unexpected section ## ${name}`);
    else if (seen.has(index)) report(number, `duplicate section ## ${name}`);
    else {
      if (index < previous) {
        report(number, `## ${name} is out of order; expected ${SECTIONS.join(", ")}`);
      }
      seen.set(index, number);
      previous = index;
    }
  }
  if (fence) report(opened, "close the fenced code block");
  if (empty) report(empty.line, `empty section ## ${empty.name}`);
  // Point at the next section, or the last actual line for a missing final section.
  const last = markdown && !markdown.endsWith("\n") ? number : Math.max(1, number - 1);
  SECTIONS.forEach((name, index) => {
    if (seen.has(index)) return;
    let next = index + 1;
    while (next < SECTIONS.length && !seen.has(next)) next++;
    report(seen.get(next) ?? last, `missing section ## ${name}`);
  });
  return title;
}

/** @param {string} text */
export function parseMap(text) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Report} */
  const report = (line, message) => {
    problems.push(`line ${line}: ${message}`);
  };
  if (typeof text !== "string") text = "";
  const opens = /^---[ \t]*\r?\n/.test(text);
  const close = opens && /\n---[ \t]*\r?(?:\n|$)/.exec(text);
  if (!close) {
    report(1, opens ? "close frontmatter with ---" : "start the file with --- frontmatter");
  }
  const header = close ? text.slice(0, close.index).split(/\r?\n/) : [];
  const markdown = close ? text.slice(close.index + close[0].length) : text;
  const fields = close
    ? frontmatter(header, report)
    : { covers: [], status: null, lastVerified: null };
  const title = body(markdown, close ? header.length + 2 : 1, report);
  return { title, markdown, ...fields, problems };
}

/**
 * Validation guarantees both keys occur exactly once before the body, so only replace the first
 * value of each, leaving any quotes, comments, example frontmatter and mixed line endings intact.
 * @param {string} text
 * @param {string} date
 */
export function markVerified(text, date) {
  if (!isDate(date)) throw new Error("Expected a YYYY-MM-DD verification date");
  const { problems } = parseMap(text);
  if (problems.length) throw new Error(problems.join("\n"));
  return text
    .replace(/(\nstatus:[ \t]+["']?)\w+/, "$1verified")
    .replace(/(\nlast_verified:[ \t]+["']?)[\w-]+/, `$1${date}`);
}
