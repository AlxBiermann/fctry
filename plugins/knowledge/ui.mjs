// A browser ES module: the view `fctry-knowledge-library` of the knowledge base. fctry sets
// `project` (the project chosen in the sidebar, or null) and `fctry` on the element, again on
// every change. Everything it shows comes from the `knowledge.*` commands.
const TAG = "fctry-knowledge-library";
/** From this width the spaces stand beside the pane; below it they fold into `Browse spaces`. */
const WIDE = "(min-width: 900px)";
/** The headings of the tree, by space kind, in the order `knowledge.spaces` lists the spaces. */
const GROUPS = [
  ["repository", "Projects"],
  ["user", "You"],
  ["organisation", "Organisation"],
  ["project", "Other projects"],
  ["topic", "Topics"],
];
/** The kinds a shared space can have, as the space form names them. */
const KINDS = [
  ["user", "You"],
  ["organisation", "Organisation"],
  ["project", "Project without a repository"],
  ["topic", "Topic"],
];
const SEARCH_LIMIT = 25;
const LIST_LIMIT = 200;
const SEARCH_DELAY_MS = 200;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
*, *::before, *::after { box-sizing: border-box; }
:host {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1.75rem;
  font-size: var(--fs-card);
  line-height: 1.4;
}
h2, h3, h4, h5, h6, p, ul, ol, pre, blockquote, table, hr { margin: 0; }
input, select, textarea, button { font: inherit; color: inherit; }
a { color: inherit; text-decoration: underline 1px; text-underline-offset: 0.2em; }

.top { display: grid; gap: 0.75rem; }
.ask { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 1rem 2rem; }
.query {
  flex: 1 1 16rem;
  min-width: 0;
  min-height: var(--target);
  padding: 0.25rem 0;
  border: 0;
  border-bottom: 2px solid var(--text);
  border-radius: 0;
  background: none;
  color: var(--text);
  font-size: var(--fs-object);
  font-weight: 700;
  line-height: 1.25;
  appearance: none;
}
.query::placeholder { color: var(--text-faint); opacity: 1; }
/* The rule is the field: focus doubles it instead of boxing the line. */
.query:focus-visible { outline: 0; border-bottom-width: 4px; padding-bottom: calc(0.25rem - 2px); }
.query:disabled { border-bottom-color: var(--line); cursor: not-allowed; }
.sum { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 1.5rem; }

.meta { color: var(--text-quiet); font-size: var(--fs-meta); }
.mono {
  font-family: var(--mono);
  font-size: var(--fs-machine);
  font-stretch: 80%;
  font-variant-ligatures: none;
  overflow-wrap: anywhere;
}
.row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 1rem; }
.actions { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.5rem 1.5rem; }
.split {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.75rem 2rem;
}
.error {
  padding-left: 0.75rem;
  border-left: 4px solid var(--hold);
  color: var(--hold-text);
  font-weight: 700;
  white-space: pre-line;
}
.status:empty { display: none; }
.button[data-variant="text"]:disabled {
  background: none;
  color: var(--text-quiet);
  text-decoration-color: var(--line);
}

.cols { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.5rem; }
@media ${WIDE} {
  .cols { grid-template-columns: 17rem minmax(0, 1fr); gap: 2rem; align-items: start; }
}
.side, .browse > div { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; }
.side .button { justify-self: start; }
.browse > summary {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: var(--target);
  font-weight: 700;
  list-style: none;
  cursor: pointer;
}
.browse > summary::-webkit-details-marker { display: none; }
.browse > summary::before {
  border-top: 0.25rem solid transparent;
  border-bottom: 0.25rem solid transparent;
  border-left: 0.3125rem solid var(--text);
  content: "";
}
.browse[open] > summary::before { rotate: 90deg; }

.tree { display: grid; grid-template-columns: minmax(0, 1fr); }
.group { padding: 1rem 0.5rem 0.25rem 0; color: var(--text-quiet); font-size: var(--fs-meta); }
.group:first-child { padding-top: 0; }
.node {
  display: flex;
  gap: 0.375rem;
  align-items: center;
  min-height: 1.75rem;
  padding: 0 0.5rem 0 calc(var(--level) * 0.875rem + 0.375rem);
  border-left: 3px solid transparent;
  cursor: pointer;
}
.node:hover { background: var(--surface); }
.node[aria-current] { border-left-color: var(--text); background: var(--surface); font-weight: 700; }
.node:focus-visible { outline-offset: -3px; }
@media not all and ${WIDE} {
  .node { min-height: 2.25rem; }
}
.caret { flex: none; width: 0.5rem; height: 0.5rem; }
.caret[data-dir] {
  border-top: 0.25rem solid transparent;
  border-bottom: 0.25rem solid transparent;
  border-left: 0.3125rem solid var(--text-quiet);
}
.caret[data-dir="open"] { rotate: 90deg; }
.name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.name[data-kind="folder"] { color: var(--text-quiet); }
.node[aria-current] .name { color: var(--text); }
.count {
  flex: none;
  color: var(--text-quiet);
  font-size: var(--fs-meta);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}

.main, .pane { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; min-width: 0; }
.head { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.4rem; }
.title { font-size: var(--fs-object); font-weight: 700; line-height: 1.25; overflow-wrap: anywhere; }
.title:focus { outline: none; }
.say { max-width: 40rem; font-size: var(--fs-body); line-height: 1.55; }
.list { display: grid; padding: 0; border-top: 1px solid var(--line); list-style: none; }
.list > li { border-bottom: 1px solid var(--line); }
.item {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.3rem;
  /* The hover ground reaches past the text, so titles stay in line with the pane's heading. */
  width: calc(100% + 1rem);
  margin-inline: -0.5rem;
  padding: 0.75rem 0.5rem;
  border: 0;
  border-radius: 0;
  background: none;
  text-align: left;
  cursor: pointer;
}
.item:hover { background: var(--surface); }
.item:focus-visible { outline-offset: -3px; }
.item strong { font-weight: 700; overflow-wrap: anywhere; }
.item .mono { color: var(--text-quiet); }
.snippet { overflow-wrap: anywhere; }
.snippet mark { background: var(--surface-2); color: inherit; font-weight: 700; }
.rule { width: 100%; border: 0; border-top: 1px solid var(--line); }
.check { display: flex; align-items: center; gap: 0.6rem; cursor: pointer; }
.check input { margin: 0; accent-color: var(--text); cursor: pointer; }

.form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.25rem; max-width: 46rem; }
.field { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.35rem; min-width: 0; }
.label { font-weight: 700; }
.control {
  width: 100%;
  min-height: var(--target);
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--control-line);
  border-radius: 0;
  background: var(--bg);
  color: var(--text);
}
.control:focus-visible { outline-offset: 0; }
textarea.control { min-height: 22rem; font-family: var(--sans); line-height: 1.5; resize: vertical; }
textarea.control.short { min-height: 5.5rem; }
.select { position: relative; display: block; }
.select::after {
  position: absolute;
  top: 50%;
  right: 0.9rem;
  border-top: 5px solid var(--text);
  border-right: 4px solid transparent;
  border-left: 4px solid transparent;
  pointer-events: none;
  content: "";
  translate: 0 -50%;
}
.select select { appearance: none; padding-right: 2.25rem; }
.file { font-size: var(--fs-meta); }
.file::file-selector-button {
  min-height: 2rem;
  margin-right: 0.75rem;
  padding: 0 0.75rem;
  border: 1px solid var(--control-line);
  border-radius: 0;
  background: var(--bg);
  color: var(--text);
  font: inherit;
  cursor: pointer;
}

.md {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.85rem;
  min-width: 0;
  max-width: 46rem;
  font-size: var(--fs-body);
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.md h1, .md h2 { margin-top: 0.75rem; font-size: var(--fs-object); font-weight: 700; line-height: 1.25; }
.md h3, .md h4, .md h5, .md h6 { margin-top: 0.5rem; font-size: var(--fs-body); font-weight: 700; }
.md > :first-child { margin-top: 0; }
.md ul, .md ol {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.3rem;
  padding-left: 1.25rem;
}
.md li > ul, .md li > ol, .md li > p, .md li > pre { margin-top: 0.3rem; }
.md code { font-family: var(--mono); font-size: var(--fs-machine); font-stretch: 80%; font-variant-ligatures: none; }
.md :not(pre) > code { padding: 0.05rem 0.3rem; background: var(--surface); }
.md pre {
  padding: 1rem;
  overflow-x: auto;
  background: var(--machine-bg);
  color: var(--machine-text);
  line-height: 1.6;
  overflow-wrap: normal;
}
.md blockquote {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.85rem;
  padding-left: 1rem;
  border-left: 1px solid var(--line);
  color: var(--text-quiet);
}
.md hr { width: 100%; border: 0; border-top: 1px solid var(--line); }
.md .scroll { overflow-x: auto; }
.md table { border-collapse: collapse; font-size: var(--fs-card); overflow-wrap: normal; }
.md th {
  padding: 0 1rem 0.5rem 0;
  border-bottom: 2px solid var(--text);
  font-size: var(--fs-meta);
  text-align: left;
}
.md td { padding: 0.5rem 1rem 0.5rem 0; border-bottom: 1px solid var(--line); vertical-align: baseline; }
`);

/**
 * An element with its properties (attributes where the element has no such property); a
 * property that is undefined is left out, and so is a child that is null.
 */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined) continue;
    if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((child) => child !== null));
  return node;
}

const counted = (count, one, many) => `${String(count)} ${count === 1 ? one : many}`;
const messageOf = (error) => (error instanceof Error ? error.message : String(error));

/** A duration as the app says it: `41 min`, `3 h`, `4 d`. Under a minute counts as `1 min`. */
function duration(ms) {
  const minutes = Math.max(1, Math.floor(ms / MINUTE));
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.floor(ms / HOUR);
  return hours < 48 ? `${String(hours)} h` : `${String(Math.floor(hours / 24))} d`;
}

/** `changed 3 d ago by agent`; who changed it is left out when nobody is recorded. */
function changed(meta) {
  const by = meta.by ?? null;
  const who =
    by === null
      ? ""
      : by === "ui" || by === "cli"
        ? " by you"
        : ` by ${by.replace(/^plugin:/, "")}`;
  return `changed ${duration(Date.now() - Date.parse(meta.updated))} ago${who}`;
}

/** The id of a shared space made from its title: lower case with dashes, as the server slugs. */
function slugOf(title) {
  return title
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replaceAll("ß", "ss")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
}

// ---------------------------------------------------------------------------------------------
// Markdown: built as DOM nodes, so raw HTML in an entry shows as text.
// ---------------------------------------------------------------------------------------------

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}>[ \t]?(.*)$/;
const ITEM = /^( {0,3})(?:([-*+])|(\d{1,9})[.)])(?:[ \t]+(.*)|[ \t]*$)/;
const TABLE_RULE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const TICK = "`";
const INLINE = new RegExp(
  [
    `(?<tick>${TICK}+)(?<code>[\\s\\S]*?[^${TICK}])\\k<tick>(?!${TICK})`,
    `\\\\(?<esc>[\\\\${TICK}*_{}\\[\\]()#+\\-.!|>~])`,
    "(?<brk>\\\\\\n)",
    '!\\[(?<alt>[^\\]]*)\\]\\([^)\\s]*(?:\\s+"[^"]*")?\\)',
    '\\[(?<label>(?:\\\\.|[^\\]\\\\])+)\\]\\((?<href>[^)\\s]+)(?:\\s+"[^"]*")?\\)',
    "<(?<auto>(?:https?://|mailto:)[^>\\s]+)>",
    "(?<bare>\\bhttps?://[^\\s<>]*[^\\s<>.,;:!?)\\]'\"])",
    "(?<mark>\\*\\*|__)(?=\\S)(?<strong>[\\s\\S]*?\\S)\\k<mark>",
    "\\*(?=\\S)(?<em>[^*]*?[^\\s*])\\*",
    "(?<![\\p{L}\\p{N}_])_(?=\\S)(?<under>[^_]*?[^\\s_])_(?![\\p{L}\\p{N}_])",
  ].join("|"),
  "gu",
);

/** Appends a link to `parent`: an `<a>` for http, https and mailto, else its label as text. */
function link(href, label, parent) {
  let url = null;
  try {
    url = new URL(href);
  } catch {
    // A relative or broken address has no page to open from here.
  }
  if (url === null || !["http:", "https:", "mailto:"].includes(url.protocol)) {
    inline(label, parent, false);
    return;
  }
  const anchor = el("a", { href: url.href, target: "_blank", rel: "noreferrer noopener" });
  inline(label, anchor, false);
  parent.append(anchor);
}

/** Appends `text` to `parent` with code, bold, italic and links; `links` false keeps addresses as text. */
function inline(text, parent, links = true) {
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const found = match.groups;
    if (match.index > last) parent.append(text.slice(last, match.index));
    last = match.index + match[0].length;
    if (found.code !== undefined) {
      parent.append(el("code", { textContent: found.code.replace(/^ ([\s\S]*) $/, "$1") }));
    } else if (found.esc !== undefined) parent.append(found.esc);
    else if (found.brk !== undefined) parent.append(el("br"));
    else if (found.alt !== undefined) parent.append(found.alt);
    else if (found.label !== undefined) {
      if (links) link(found.href, found.label, parent);
      else inline(found.label, parent, false);
    } else if (found.auto !== undefined || found.bare !== undefined) {
      const address = found.auto ?? found.bare;
      if (links) {
        parent.append(
          el("a", {
            href: address,
            target: "_blank",
            rel: "noreferrer noopener",
            textContent: address,
          }),
        );
      } else parent.append(address);
    } else {
      const strong = found.strong !== undefined;
      const node = el(strong ? "strong" : "em");
      inline(found.strong ?? found.em ?? found.under, node, links);
      parent.append(node);
    }
  }
  if (last < text.length) parent.append(text.slice(last));
}

const indentOf = (line) => line.length - line.trimStart().length;

/** Whether a line ends the paragraph before it. */
function startsBlock(line) {
  if (FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line)) return true;
  const item = ITEM.exec(line);
  // Only a list that starts at 1 interrupts a paragraph, so `2020. A year` stays prose.
  return item !== null && (item[3] === undefined || item[3] === "1");
}

/** The cells of a table row. */
const cells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));

/** A list starting at `lines[at]`: `[node, index of the first line after it]`. */
function list(lines, at) {
  const first = ITEM.exec(lines[at]);
  const ordered = first[3] !== undefined;
  const node = el(ordered ? "ol" : "ul");
  if (ordered && first[3] !== "1") node.start = Number(first[3]);
  let i = at;
  while (i < lines.length) {
    const item = ITEM.exec(lines[i]);
    if (item === null || (item[3] !== undefined) !== ordered || RULE.test(lines[i])) break;
    const indent = item[1].length + (item[2] ?? `${item[3]}.`).length + 1;
    const inner = [item[4] ?? ""];
    i += 1;
    while (i < lines.length) {
      const line = lines[i];
      if (line.trim() === "") {
        let next = i + 1;
        while (next < lines.length && lines[next].trim() === "") next += 1;
        if (next === lines.length || indentOf(lines[next]) < indent) break;
        inner.push("");
      } else if (indentOf(line) >= indent) inner.push(line.slice(indent));
      else if (ITEM.test(line) || startsBlock(line)) break;
      else inner.push(line.trim());
      i += 1;
    }
    const content = blocks(inner);
    const lead = content[0];
    // A plain item is its text, not a paragraph in an item.
    node.append(
      el(
        "li",
        {},
        ...(lead?.tagName === "P" ? [...lead.childNodes, ...content.slice(1)] : content),
      ),
    );
    let next = i;
    while (next < lines.length && lines[next].trim() === "") next += 1;
    if (next === lines.length || ITEM.exec(lines[next]) === null) break;
    i = next;
  }
  return [node, i];
}

/** The block elements of Markdown lines. */
function blocks(lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i += 1;
      continue;
    }
    const fence = FENCE.exec(line)?.[1];
    if (fence !== undefined) {
      const close = new RegExp(`^ {0,3}${fence[0]}{${String(fence.length)},}[ \\t]*$`);
      const code = [];
      for (i += 1; i < lines.length && !close.test(lines[i]); i += 1) code.push(lines[i]);
      i += 1;
      out.push(el("pre", {}, el("code", { textContent: code.join("\n") })));
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading !== null) {
      const node = el(`h${String(heading[1].length)}`);
      inline(heading[2], node);
      out.push(node);
      i += 1;
      continue;
    }
    if (RULE.test(line)) {
      out.push(el("hr"));
      i += 1;
      continue;
    }
    if (QUOTE.test(line)) {
      const quoted = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i += 1) quoted.push(QUOTE.exec(lines[i])[1]);
      out.push(el("blockquote", {}, ...blocks(quoted)));
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1])) {
      const head = cells(line);
      const aligns = cells(lines[i + 1]).map((rule) =>
        rule.endsWith(":") ? (rule.startsWith(":") ? "center" : "right") : undefined,
      );
      if (head.length === aligns.length) {
        const cell = (tag, text, column) => {
          const node = el(
            tag,
            aligns[column] === undefined ? {} : { style: `text-align: ${aligns[column]}` },
          );
          inline(text ?? "", node);
          return node;
        };
        const body = el("tbody");
        for (i += 2; i < lines.length && lines[i].includes("|"); i += 1) {
          const row = cells(lines[i]);
          body.append(el("tr", {}, ...head.map((_, column) => cell("td", row[column], column))));
        }
        const table = el(
          "table",
          {},
          el("thead", {}, el("tr", {}, ...head.map((text, column) => cell("th", text, column)))),
          body,
        );
        out.push(el("div", { className: "scroll" }, table));
        continue;
      }
    }
    if (ITEM.test(line)) {
      const [node, next] = list(lines, i);
      out.push(node);
      i = next;
      continue;
    }
    const prose = [];
    for (; i < lines.length && lines[i].trim() !== ""; i += 1) {
      if (prose.length > 0 && startsBlock(lines[i])) break;
      // Two spaces at the end of a line break it; `inline` reads the backslash form.
      prose.push(/ {2,}$/.test(lines[i]) ? `${lines[i].trim()}\\` : lines[i].trim());
    }
    const node = el("p");
    inline(prose.join("\n").replace(/\\$/, ""), node);
    out.push(node);
  }
  return out;
}

/** The body of an entry as elements. */
function markdown(text) {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^\t+/, (tabs) => "    ".repeat(tabs.length)));
  return el("div", { className: "md" }, ...blocks(lines));
}

// ---------------------------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------------------------

class Library extends HTMLElement {
  #fctry = null;
  /** The project chosen in the sidebar; null for all projects. */
  #project = null;
  #projectSeen = false;
  /** The `knowledge.spaces` result; null until it arrived. */
  #spaces = null;
  /**
   * What the pane shows: `overview`, `space` (`space`, `folder`), `search` (`query`, `back`),
   * `entry` (`id`, `from`), `entry-form` (`id` or null, `from`) or `space-form` (`id` or null,
   * `from`). `back` and `from` are the view to return to.
   */
  #view = { kind: "overview" };
  /** The listing, search result or entry of the view. */
  #data = null;
  /** The values of the open form. */
  #form = null;
  #busy = false;
  #error = null;
  /** The sentence of the last finished action (`Deleted "..."`). */
  #notice = "";
  /** Whether the question before a delete or a removal is open. */
  #asking = false;
  /** The expanded rows of the tree: a space id, or `<space id>|<folder>`. */
  #open = new Set();
  /** The row of the tree the keyboard is on. */
  #treeKey = null;
  /** Whether a search with a project chosen stays in it and the shared spaces. */
  #onlyProject = true;
  /** Whether `Browse spaces` is open on a narrow screen. */
  #browse = false;
  #request = 0;
  #timer = null;
  #wide = window.matchMedia(WIDE);
  #query;
  #add;
  #sum;
  #side;
  #status;
  #pane;

  #onFocus = () => {
    // An open form keeps its caret: nothing is loaded again while one is open.
    if (this.#spaces !== null && !this.#busy && this.#form === null) {
      void this.#show(this.#view, { keep: true });
    }
  };
  #onWidth = () => {
    if (this.#spaces !== null) this.#render();
  };

  constructor() {
    super();
    this.#query = el("input", {
      className: "query",
      type: "text",
      role: "searchbox",
      enterKeyHint: "search",
      placeholder: "Search what the factory knows",
      autocomplete: "off",
      spellcheck: false,
      "aria-label": "Search the knowledge base",
      oninput: () => {
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => this.#search(), SEARCH_DELAY_MS);
      },
      onkeydown: (event) => {
        if (event.key === "Enter") this.#search();
        else if (event.key === "Escape" && this.#query.value !== "") {
          this.#query.value = "";
          this.#search();
        }
      },
    });
    this.#add = el("button", {
      className: "button",
      type: "button",
      textContent: "Add entry",
      onclick: () => this.#editEntry(null),
    });
    this.#sum = el("p", { className: "sum meta" });
    this.#side = el("nav", { className: "side", "aria-label": "Spaces" });
    this.#status = el("p", { className: "status meta", role: "status" });
    this.#pane = el("section", { className: "pane" });
    this.attachShadow({ mode: "open" }).append(
      el(
        "div",
        { className: "top" },
        el("div", { className: "ask" }, this.#query, this.#add),
        this.#sum,
      ),
      el(
        "div",
        { className: "cols" },
        this.#side,
        el("div", { className: "main" }, this.#status, this.#pane),
      ),
    );
  }

  connectedCallback() {
    window.addEventListener("focus", this.#onFocus);
    this.#wide.addEventListener("change", this.#onWidth);
  }

  disconnectedCallback() {
    window.removeEventListener("focus", this.#onFocus);
    this.#wide.removeEventListener("change", this.#onWidth);
    clearTimeout(this.#timer);
  }

  set fctry(value) {
    const first = this.#fctry === null;
    this.#fctry = value;
    if (value?.styles) this.shadowRoot.adoptedStyleSheets = [value.styles, sheet];
    if (first && value) void this.#show(this.#view);
  }

  get fctry() {
    return this.#fctry;
  }

  set project(value) {
    const before = this.#project?.id ?? null;
    this.#project = value ?? null;
    const now = this.#project?.id ?? null;
    if (!this.#projectSeen) {
      this.#projectSeen = true;
      return;
    }
    if (now === before || this.#spaces === null || this.#form !== null) return;
    if (now === null) this.#render();
    else void this.#show({ kind: "space", space: `projects/${now}`, folder: "" });
  }

  get project() {
    return this.#project;
  }

  // -------------------------------------------------------------------------------------------
  // Loading and acting
  // -------------------------------------------------------------------------------------------

  #rpc(name, input) {
    return this.#fctry.rpc(`knowledge.${name}`, input);
  }

  /** What a view shows, from the server. */
  #fetch(view) {
    switch (view.kind) {
      case "overview":
        return this.#rpc("list", { limit: 20 });
      case "space":
        return this.#rpc("list", {
          space: view.space,
          ...(view.folder === "" ? {} : { folder: view.folder }),
          limit: LIST_LIMIT,
        });
      case "search":
        return this.#rpc("search", {
          query: view.query,
          limit: SEARCH_LIMIT,
          ...(this.#project !== null && this.#onlyProject ? { project: this.#project.id } : {}),
        });
      case "entry":
        return this.#rpc("get", { id: view.id });
      default:
        return null;
    }
  }

  /**
   * Loads the spaces and what `view` shows, then shows it. A failure keeps the view that was
   * open and says why above it; `keep` leaves the notice and an open question as they are.
   */
  async #show(view, { notice = "", keep = false } = {}) {
    this.#request += 1;
    const request = this.#request;
    if (!keep) {
      this.#notice = notice;
      this.#asking = false;
    }
    let error = null;
    try {
      const [spaces, data] = await Promise.all([this.#rpc("spaces", {}), this.#fetch(view)]);
      if (request !== this.#request) return;
      this.#spaces = spaces;
      this.#view = view;
      this.#data = data;
      if (view.kind !== "entry-form" && view.kind !== "space-form") this.#form = null;
      this.#reveal(view);
    } catch (failure) {
      if (request !== this.#request) return;
      error = messageOf(failure);
    }
    if (!keep || error !== null) this.#error = error;
    this.#render();
  }

  /** Runs one write with the controls disabled; a failure shows above the pane's content. */
  async #act(work) {
    this.#busy = true;
    this.#error = null;
    this.#render();
    try {
      await work();
    } catch (error) {
      this.#error = messageOf(error);
    }
    this.#busy = false;
    this.#render();
  }

  /** Searches for what the query line holds; under two characters the listing before it returns. */
  #search() {
    clearTimeout(this.#timer);
    if (this.#form !== null) return;
    const query = this.#query.value.trim();
    const searching = this.#view.kind === "search";
    const back = searching ? this.#view.back : this.#place();
    if (query.length >= 2) void this.#show({ kind: "search", query, back });
    else if (searching) void this.#show(back);
  }

  /** The listing the open view belongs to: where `Discard changes` and a cleared search return. */
  #place() {
    const view = this.#view;
    if (view.kind === "overview" || view.kind === "space") return view;
    if (view.kind === "search") return view.back;
    if (view.kind === "entry" && this.#data !== null) {
      return { kind: "space", space: this.#data.space, folder: this.#data.folder };
    }
    return view.from ?? { kind: "overview" };
  }

  /** The space and folder the tree marks for a view; null when it marks none. */
  #marked(view = this.#view) {
    if (view.kind === "space") return view;
    if (view.kind === "entry" && this.#data !== null) return this.#data;
    return null;
  }

  /** Opens the tree down to the row of `view`. */
  #reveal(view) {
    const at = this.#marked(view);
    if (at === null) return;
    const parts = at.folder === "" ? [] : at.folder.split("/");
    // A row is shown by opening what is above it; whether it is open itself stays as it is.
    if (parts.length > 0) this.#open.add(at.space);
    for (let depth = 1; depth < parts.length; depth += 1) {
      this.#open.add(`${at.space}|${parts.slice(0, depth).join("/")}`);
    }
    this.#treeKey = at.folder === "" ? at.space : `${at.space}|${at.folder}`;
  }

  #space(id) {
    return this.#spaces?.spaces.find((space) => space.id === id) ?? null;
  }

  /** The spaces an entry can be added to: registered projects and shared spaces. */
  #writable() {
    return this.#spaces.spaces.filter((space) => space.registered);
  }

  // -------------------------------------------------------------------------------------------
  // Forms
  // -------------------------------------------------------------------------------------------

  /** Opens the entry form: empty for a new entry (`entry` null), else with the entry's values. */
  #editEntry(entry) {
    if (this.#spaces === null) return;
    const from = this.#view;
    if (entry === null) {
      const at = this.#marked();
      const writable = this.#writable().map((space) => space.id);
      const wanted = [
        at?.space,
        this.#project === null ? undefined : `projects/${this.#project.id}`,
        "shared/me",
        writable[0],
      ].find((id) => writable.includes(id));
      this.#form = {
        title: "",
        space: wanted ?? "",
        folder: at !== null && at.space === wanted ? at.folder : "",
        tags: "",
        source: "",
        body: "",
      };
    } else {
      this.#form = {
        title: entry.title,
        tags: entry.tags.join(", "),
        source: entry.source ?? "",
        body: entry.body,
      };
    }
    this.#view = { kind: "entry-form", id: entry?.id ?? null, from };
    this.#error = null;
    this.#notice = "";
    this.#render();
    this.#pane.querySelector("input")?.focus();
  }

  #saveEntry() {
    const { id, from } = this.#view;
    const form = this.#form;
    const tags = form.tags
      .split(",")
      .map((tag) => tag.trim())
      .filter((tag) => tag !== "");
    return this.#act(async () => {
      const saved =
        id === null
          ? await this.#rpc("add", {
              space: form.space,
              title: form.title,
              body: form.body,
              ...(form.folder.trim() === "" ? {} : { folder: form.folder.trim() }),
              ...(tags.length === 0 ? {} : { tags }),
              ...(form.source.trim() === "" ? {} : { source: form.source }),
            })
          : await this.#rpc("update", {
              id,
              title: form.title,
              body: form.body,
              tags,
              source: form.source,
            });
      this.#form = null;
      await this.#show(
        // An entry edited from its reader goes back to where the reader was opened from.
        { kind: "entry", id: saved.id, from: from.kind === "entry" ? from.from : from },
        { notice: `Saved "${saved.title}".` },
      );
    });
  }

  /** Opens the space form: empty for a new shared space (`space` null). */
  #editSpace(space) {
    this.#form =
      space === null
        ? { title: "", kind: "topic", description: "" }
        : { title: space.title, kind: space.kind, description: space.description };
    this.#view = { kind: "space-form", id: space?.id ?? null, from: this.#view };
    this.#error = null;
    this.#notice = "";
    this.#browse = false;
    this.#render();
    this.#pane.querySelector("input")?.focus();
  }

  #saveSpace() {
    const form = this.#form;
    const id = this.#view.id?.slice("shared/".length) ?? slugOf(form.title);
    return this.#act(async () => {
      if (this.#view.id === null && this.#space(`shared/${id}`) !== null) {
        throw new Error(`A space shared/${id} exists already. Give this one another title.`);
      }
      if (id === "") throw new Error("The title needs at least one letter or digit.");
      const saved = await this.#rpc("space", { id, ...form });
      this.#form = null;
      await this.#show(
        { kind: "space", space: saved.id, folder: "" },
        { notice: `Saved "${saved.title}".` },
      );
    });
  }

  #discard() {
    this.#form = null;
    void this.#show(this.#view.from);
  }

  #deleteEntry(entry) {
    return this.#act(async () => {
      await this.#rpc("delete", { id: entry.id });
      const { spaces } = await this.#rpc("spaces", {});
      const space = spaces.find((candidate) => candidate.id === entry.space);
      const left = space?.folders.some((folder) => folder.path === entry.folder) === true;
      await this.#show(
        space === undefined
          ? { kind: "overview" }
          : { kind: "space", space: entry.space, folder: left ? entry.folder : "" },
        { notice: `Deleted "${entry.title}".` },
      );
    });
  }

  #removeSpace(space) {
    return this.#act(async () => {
      await this.#rpc("space-remove", { id: space.id.slice("shared/".length) });
      await this.#show({ kind: "overview" }, { notice: `Removed "${space.title}".` });
    });
  }

  // -------------------------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------------------------

  #text(textContent, onclick) {
    return el("button", {
      className: "button",
      "data-variant": "text",
      type: "button",
      disabled: this.#busy,
      textContent,
      onclick,
    });
  }

  #render() {
    const root = this.shadowRoot;
    const focused = root.activeElement;
    const inTree = focused !== null && this.#side.contains(focused);
    const inPane = focused !== null && this.#pane.contains(focused);
    const form = this.#form !== null;
    this.#query.disabled = form || this.#spaces === null;
    this.#add.disabled = form || this.#busy || this.#spaces === null;
    this.#status.textContent = this.#notice;
    const alert =
      this.#error === null
        ? null
        : el("p", { className: "error", role: "alert", textContent: this.#error });
    if (this.#spaces === null) {
      this.#pane.replaceChildren(...(alert === null ? [] : [alert]));
      return;
    }
    const { entries, spaces, root: path } = this.#spaces;
    this.#sum.replaceChildren(
      el("span", {
        textContent: `${counted(entries, "entry", "entries")} in ${counted(spaces.length, "space", "spaces")}`,
      }),
      el("span", { className: "mono", textContent: path }),
      this.#text("Copy path", () => {
        void navigator.clipboard.writeText(path).then(() => {
          this.#notice = "Copied the path.";
          this.#status.textContent = this.#notice;
        });
      }),
    );
    this.#renderSide();
    this.#pane.replaceChildren(...(alert === null ? [] : [alert]), ...this.#paneContent());
    if (inTree) this.#side.querySelector('.node[tabindex="0"]')?.focus();
    else if (inPane) this.#pane.querySelector("[data-focus]")?.focus({ preventScroll: true });
  }

  /** The heading of a pane; it takes the focus when the control that had it is gone. */
  #heading(textContent) {
    return el("h2", { className: "title", tabIndex: -1, "data-focus": "", textContent });
  }

  // The tree ----------------------------------------------------------------------------------

  /** The rows of the tree that show now, in order, with the group headings between them. */
  #rows() {
    const marked = this.#marked();
    const rows = [];
    for (const [kind, title] of GROUPS) {
      const group = this.#spaces.spaces.filter((space) => space.kind === kind);
      if (group.length === 0) continue;
      rows.push({ heading: title });
      for (const space of group) {
        const open = this.#open.has(space.id);
        rows.push({
          key: space.id,
          space: space.id,
          folder: "",
          level: 0,
          name: space.title,
          note: space.registered ? null : "not registered",
          count: space.entries,
          expandable: space.folders.length > 0,
          open,
          current: marked?.space === space.id && marked.folder === "",
        });
        if (!open) continue;
        for (const folder of space.folders) {
          const parts = folder.path.split("/");
          const parents = parts.slice(0, -1).map((_, at) => parts.slice(0, at + 1).join("/"));
          if (!parents.every((parent) => this.#open.has(`${space.id}|${parent}`))) continue;
          const below = space.folders.filter((other) => other.path.startsWith(`${folder.path}/`));
          const key = `${space.id}|${folder.path}`;
          rows.push({
            key,
            space: space.id,
            folder: folder.path,
            level: parts.length,
            name: parts.at(-1),
            note: null,
            count: below.reduce((sum, other) => sum + other.entries, folder.entries),
            expandable: below.length > 0,
            open: this.#open.has(key),
            current: marked?.space === space.id && marked.folder === folder.path,
          });
        }
      }
    }
    return rows;
  }

  #toggle(key, open) {
    if (open) this.#open.add(key);
    else this.#open.delete(key);
    this.#treeKey = key;
    this.#renderSide();
    this.#side.querySelector('.node[tabindex="0"]')?.focus();
  }

  #renderSide() {
    const rows = this.#rows();
    const items = rows.filter((row) => row.key !== undefined);
    const stop =
      items.find((row) => row.key === this.#treeKey) ??
      items.find((row) => row.current) ??
      items[0];
    const tree = el("div", {
      className: "tree",
      role: "tree",
      "aria-label": "Spaces and folders",
      onfocusin: (event) => {
        const key = event.target.closest(".node")?.dataset.key;
        if (key === undefined) return;
        this.#treeKey = key;
        for (const node of tree.querySelectorAll(".node"))
          node.tabIndex = node === event.target ? 0 : -1;
      },
      onkeydown: (event) => {
        const nodes = [...tree.querySelectorAll(".node")];
        const at = nodes.indexOf(event.target);
        if (at < 0) return;
        const row = items[at];
        const moves = {
          ArrowDown: () => nodes[at + 1]?.focus(),
          ArrowUp: () => nodes[at - 1]?.focus(),
          Home: () => nodes[0].focus(),
          End: () => nodes.at(-1).focus(),
          ArrowRight: () => {
            if (row.expandable && !row.open) this.#toggle(row.key, true);
            else if (row.expandable) nodes[at + 1]?.focus();
          },
          ArrowLeft: () => {
            if (row.expandable && row.open) this.#toggle(row.key, false);
            else
              nodes[
                items.findLastIndex((other, index) => index < at && other.level < row.level)
              ]?.focus();
          },
          Enter: () => nodes[at].click(),
          " ": () => nodes[at].click(),
        };
        const move = moves[event.key];
        if (move === undefined) return;
        event.preventDefault();
        move();
      },
    });
    for (const row of rows) {
      if (row.heading !== undefined) {
        tree.append(
          el("div", { className: "group", role: "presentation", textContent: row.heading }),
        );
        continue;
      }
      tree.append(
        el(
          "div",
          {
            className: "node",
            role: "treeitem",
            tabIndex: row === stop ? 0 : -1,
            style: `--level: ${String(row.level)}`,
            "data-key": row.key,
            "aria-level": String(row.level + 1),
            "aria-expanded": row.expandable ? String(row.open) : undefined,
            "aria-current": row.current ? "true" : undefined,
            onclick: () => {
              if (this.#form !== null || this.#busy) return;
              if (row.expandable && !(row.current && row.open)) this.#open.add(row.key);
              else this.#open.delete(row.key);
              this.#treeKey = row.key;
              this.#browse = false;
              if (this.#view.kind === "search") this.#query.value = "";
              void this.#show({ kind: "space", space: row.space, folder: row.folder });
            },
          },
          el("span", {
            className: "caret",
            "data-dir": row.expandable ? (row.open ? "open" : "closed") : undefined,
          }),
          el("span", {
            className: "name",
            "data-kind": row.level === 0 ? "space" : "folder",
            textContent: row.name,
          }),
          row.note === null ? null : el("span", { className: "count", textContent: row.note }),
          row.count === 0
            ? null
            : el("span", { className: "count", textContent: String(row.count) }),
        ),
      );
    }
    const create = this.#text("New shared space", () => this.#editSpace(null));
    create.disabled = this.#busy || this.#form !== null;
    if (this.#wide.matches) {
      this.#side.replaceChildren(tree, create);
      return;
    }
    const browse = el(
      "details",
      {
        className: "browse",
        open: this.#browse,
        ontoggle: () => {
          this.#browse = browse.open;
        },
      },
      el("summary", { textContent: "Browse spaces" }),
      el("div", {}, tree, create),
    );
    this.#side.replaceChildren(browse);
  }

  // The pane ----------------------------------------------------------------------------------

  #paneContent() {
    switch (this.#view.kind) {
      case "space":
        return this.#spacePane();
      case "search":
        return this.#searchPane();
      case "entry":
        return this.#reader();
      case "entry-form":
        return this.#entryForm();
      case "space-form":
        return this.#spaceForm();
      default:
        return this.#overview();
    }
  }

  #openEntry(id) {
    if (this.#busy) return;
    void this.#show({ kind: "entry", id, from: this.#view });
  }

  /** One entry of a listing or a search result, as one button. */
  #item(meta) {
    const lines = [
      el("strong", { textContent: meta.title }),
      el("span", { className: "mono", textContent: meta.id }),
    ];
    if (meta.snippet !== undefined) {
      const snippet = el("span", { className: "snippet" });
      let last = 0;
      for (const [start, end] of meta.marks) {
        snippet.append(
          meta.snippet.slice(last, start),
          el("mark", { textContent: meta.snippet.slice(start, end) }),
        );
        last = end;
      }
      snippet.append(meta.snippet.slice(last));
      lines.push(snippet);
    }
    lines.push(
      el(
        "span",
        { className: "row meta" },
        meta.tags.length === 0 ? null : el("span", { textContent: meta.tags.join(", ") }),
        el("span", { textContent: changed(meta) }),
      ),
    );
    return el(
      "li",
      {},
      el(
        "button",
        { className: "item", type: "button", onclick: () => this.#openEntry(meta.id) },
        ...lines,
      ),
    );
  }

  #list(entries) {
    return el("ul", { className: "list" }, ...entries.map((entry) => this.#item(entry)));
  }

  #say(textContent) {
    return el("p", { className: "say", textContent });
  }

  #overview() {
    const { entries } = this.#data;
    return [
      this.#heading("Recently changed"),
      entries.length === 0
        ? this.#say(
            "Nothing is recorded yet. Add an entry here, or tell your agent: /fctry:knowledge ingest <file, link or text>.",
          )
        : this.#list(entries),
    ];
  }

  #spacePane() {
    const { space: id, folder } = this.#view;
    const { entries, total } = this.#data;
    const space = this.#space(id);
    const title = space?.title ?? id;
    const shared = id.startsWith("shared/") && folder === "" && space !== null;
    const actions = [];
    if (shared && this.#asking) {
      actions.push(
        el("span", { textContent: `Remove "${title}"?` }),
        this.#text("Remove space", () => this.#removeSpace(space)),
        this.#text("Keep space", () => {
          this.#asking = false;
          this.#render();
        }),
      );
    } else if (shared) {
      actions.push(this.#text("Edit space", () => this.#editSpace(space)));
      if (space.entries === 0) {
        actions.push(
          this.#text("Remove space", () => {
            this.#asking = true;
            this.#render();
          }),
        );
      }
    }
    const empty = !id.startsWith("projects/")
      ? "This space is empty. Add an entry, or ingest a document with /fctry:knowledge ingest."
      : space?.registered === true
        ? `This space is empty. Agents fill it while they work on ${title}; you can add an entry now.`
        : "This space is empty.";
    return [
      el(
        "div",
        { className: "head" },
        el(
          "div",
          { className: "split" },
          this.#heading(folder === "" ? title : folder.split("/").at(-1)),
          actions.length === 0 ? null : el("div", { className: "actions" }, ...actions),
        ),
        el(
          "p",
          { className: "row meta" },
          el("span", { className: "mono", textContent: folder === "" ? id : `${id}/${folder}` }),
          folder === "" && space !== null && space.description !== ""
            ? el("span", { textContent: space.description })
            : null,
          space?.registered === false
            ? el("span", { textContent: "This project is not registered in fctry." })
            : null,
        ),
      ),
      entries.length === 0 ? this.#say(empty) : this.#list(entries),
      total > entries.length
        ? el("p", {
            className: "meta",
            textContent: `These are the ${String(entries.length)} newest of ${String(total)} entries. Search for the others.`,
          })
        : null,
    ].filter((node) => node !== null);
  }

  #searchPane() {
    const { query } = this.#view;
    const { results, matched } = this.#data;
    const scope =
      this.#project === null
        ? null
        : el(
            "label",
            { className: "check" },
            el("input", {
              type: "checkbox",
              checked: this.#onlyProject,
              onchange: (event) => {
                this.#onlyProject = event.currentTarget.checked;
                void this.#show(this.#view);
              },
            }),
            el("span", { textContent: `Only ${this.#project.name} and the shared spaces` }),
          );
    if (results.length === 0) {
      const say = this.#say(`Nothing matches "${query}". Try fewer or other words.`);
      say.tabIndex = -1;
      say.dataset.focus = "";
      return [say, scope].filter((node) => node !== null);
    }
    return [
      el(
        "div",
        { className: "head" },
        this.#heading(
          results.length === SEARCH_LIMIT
            ? `The ${String(SEARCH_LIMIT)} best matches for "${query}"`
            : `${results.length === 1 ? "1 entry matches" : `${String(results.length)} entries match`} "${query}"`,
        ),
        matched === "any"
          ? el("p", {
              className: "meta",
              textContent: "No entry holds every word. These hold at least one.",
            })
          : null,
      ),
      scope,
      this.#list(results),
    ].filter((node) => node !== null);
  }

  #reader() {
    const entry = this.#data;
    const { from } = this.#view;
    const space = this.#space(entry.space);
    const place = [
      space?.title ?? entry.space,
      ...(entry.folder === "" ? [] : entry.folder.split("/")),
    ];
    const ways = [
      from?.kind === "search"
        ? this.#text(`Results for "${from.query}"`, () => void this.#show(from))
        : null,
      this.#text(
        place.join(" / "),
        () => void this.#show({ kind: "space", space: entry.space, folder: entry.folder }),
      ),
    ];
    const actions = this.#asking
      ? [
          el("span", {
            textContent: `Delete "${entry.title}"? Its file is removed from the disk.`,
          }),
          this.#text("Delete entry", () => this.#deleteEntry(entry)),
          this.#text("Keep entry", () => {
            this.#asking = false;
            this.#render();
          }),
        ]
      : [
          this.#text("Edit entry", () => this.#editEntry(entry)),
          this.#text("Delete entry", () => {
            this.#asking = true;
            this.#render();
          }),
        ];
    const body = markdown(entry.body);
    // A document that opens with its own title would show it twice under the entry's title.
    const opening = body.firstElementChild;
    if (opening?.tagName === "H1" && opening.textContent.trim() === entry.title) opening.remove();
    return [
      el("div", { className: "actions" }, ...ways.filter((node) => node !== null)),
      el(
        "div",
        { className: "head" },
        el("p", { className: "mono", textContent: entry.id }),
        this.#heading(entry.title),
        el(
          "div",
          { className: "split" },
          el(
            "p",
            { className: "row meta" },
            entry.tags.length === 0 ? null : el("span", { textContent: entry.tags.join(", ") }),
            el("span", { textContent: changed(entry) }),
            entry.source === null
              ? null
              : el("span", { className: "mono", textContent: entry.source }),
          ),
          el("div", { className: "actions" }, ...actions),
        ),
      ),
      el("hr", { className: "rule" }),
      body,
    ];
  }

  /** A labelled control whose value lives in the open form under `name`. */
  #field(name, label, hint, control) {
    control.id = name;
    control.disabled = this.#busy;
    if (control.type !== "file") {
      control.value = this.#form[name];
      control.oninput = () => {
        this.#form[name] = control.value;
      };
    }
    if (hint !== null) control.setAttribute("aria-describedby", `${name}-hint`);
    return el(
      "div",
      { className: "field" },
      el("label", { className: "label", htmlFor: name, textContent: label }),
      control.tagName === "SELECT" ? el("span", { className: "select" }, control) : control,
      hint === null ? null : el("p", { id: `${name}-hint`, className: "meta", textContent: hint }),
    );
  }

  #formButtons(save) {
    return el(
      "div",
      { className: "actions" },
      el("button", {
        className: "button",
        type: "submit",
        disabled: this.#busy,
        textContent: save,
      }),
      this.#text("Discard changes", () => this.#discard()),
    );
  }

  #entryForm() {
    const { id } = this.#view;
    const title = el("input", {
      className: "control",
      type: "text",
      required: true,
      maxLength: 160,
    });
    const source = el("input", { className: "control", type: "text", maxLength: 500 });
    const body = el("textarea", { className: "control", required: true, spellcheck: true });
    const file = el("input", {
      className: "file",
      type: "file",
      accept: ".md,.markdown,.txt,text/*",
      onchange: async () => {
        const picked = file.files[0];
        if (picked === undefined) return;
        const text = await picked.text();
        const form = this.#form;
        if (form === null) return;
        form.body = text;
        body.value = text;
        if (form.title.trim() === "") {
          form.title = (
            /^#[ \t]+(.+?)[ \t#]*$/m.exec(text)?.[1] ?? picked.name.replace(/\.[^.]+$/, "")
          ).slice(0, 160);
          title.value = form.title;
        }
        if (form.source.trim() === "") {
          form.source = `file:${picked.name}`;
          source.value = form.source;
        }
      },
    });
    const place =
      id === null
        ? [
            this.#field(
              "space",
              "Space",
              null,
              el(
                "select",
                { className: "control" },
                ...GROUPS.map(([kind, label]) => {
                  const options = this.#writable()
                    .filter((space) => space.kind === kind)
                    .map((space) => el("option", { value: space.id, textContent: space.title }));
                  return options.length === 0 ? null : el("optgroup", { label }, ...options);
                }).filter((group) => group !== null),
              ),
            ),
            this.#field(
              "folder",
              "Folder",
              "Optional. Lowercase words with dashes, nested with slashes, for example deploy/hetzner.",
              el("input", { className: "control", type: "text", spellcheck: false }),
            ),
          ]
        : [el("p", { className: "mono", textContent: id })];
    return [
      el(
        "form",
        {
          className: "form",
          onsubmit: (event) => {
            event.preventDefault();
            void this.#saveEntry();
          },
        },
        this.#heading(id === null ? "Add entry" : "Edit entry"),
        this.#field("title", "Title", null, title),
        ...place,
        this.#field(
          "tags",
          "Tags",
          "Optional. Comma-separated, lowercase with dashes.",
          el("input", { className: "control", type: "text", spellcheck: false }),
        ),
        this.#field(
          "source",
          "Source",
          "Optional. Where this comes from: a file, a link or a task.",
          source,
        ),
        this.#field("body", "Body", "Markdown.", body),
        this.#field("file", "Fill from a text file", null, file),
        this.#formButtons("Save entry"),
      ),
    ];
  }

  #spaceForm() {
    const { id } = this.#view;
    const slug = el("p", { className: "mono" });
    const title = el("input", {
      className: "control",
      type: "text",
      required: true,
      maxLength: 160,
    });
    const showSlug = () => {
      const made = slugOf(this.#form.title);
      slug.textContent = id ?? (made === "" ? "" : `shared/${made}`);
    };
    const field = this.#field("title", "Title", null, title);
    title.addEventListener("input", showSlug);
    showSlug();
    field.append(slug);
    return [
      el(
        "form",
        {
          className: "form",
          onsubmit: (event) => {
            event.preventDefault();
            void this.#saveSpace();
          },
        },
        this.#heading(id === null ? "New shared space" : "Edit space"),
        field,
        this.#field(
          "kind",
          "Kind",
          null,
          el(
            "select",
            { className: "control" },
            ...KINDS.map(([value, textContent]) => el("option", { value, textContent })),
          ),
        ),
        this.#field(
          "description",
          "Description",
          "Optional. One sentence on what belongs in this space.",
          el("textarea", { className: "control short", maxLength: 500 }),
        ),
        this.#formButtons(id === null ? "Create space" : "Save space"),
      ),
    ];
  }
}

if (customElements.get(TAG) === undefined) customElements.define(TAG, Library);
