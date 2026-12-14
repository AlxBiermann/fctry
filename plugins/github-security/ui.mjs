// @ts-check
// A browser ES module: the view `fctry-github-security-vulnerabilities` and the task tab
// `fctry-github-security-task` of the GitHub Security plugin. fctry sets `project` (the view:
// the project chosen in the sidebar, or null) or `task` (the tab), and `fctry` on the element,
// again on every change. Everything shown comes from `github-security.list`; `Sync now` and the
// retries run `github-security.sync`, and a confirmed step runs `github-security.prepare`.
// The toolbar is built once and the list is rebuilt in place: focus, typed search text and every
// open disclosure stay where they are. Remote fields are only ever text; links open only for
// github.com, and navigation goes only to local paths.
/** @import { EventType, FactoryEvent, PluginUiHost, Project, TaskDetail } from "@fctry/plugin-sdk" */
const VIEW_TAG = "fctry-github-security-vulnerabilities";
const TAB_TAG = "fctry-github-security-task";
const VIEW_PATH = "/views/github-security/vulnerabilities";
const GITHUB_SETTINGS = "/settings/plugins/github";
const GITHUB_PLUGIN = "/plugins/github";
/** How long a burst of events is collected before the list is read again. */
const RELOAD_MS = 150;

/**
 * @typedef {"critical" | "high" | "medium" | "low"} Severity
 * @typedef {"bump" | "migration" | "decision" | "existing" | "reconsider" | "confirm" | "verification" | "replan" | "closed"} Action
 * @typedef {"bump" | "plan" | "link"} Approach
 * @typedef {{ number: number, url: string, state: string, ci: string }} WorkPr
 * @typedef {object} Work
 * @property {string | null} id
 * @property {string | null} process
 * @property {string | null} href
 * @property {string | null} stage
 * @property {string | null} status
 * @property {WorkPr | null} pr
 * @property {"passing" | "failing" | "running" | null} gate
 * @property {string | null} review
 */

/**
 * One affected dependency with the evidence and actions for this project and manifest.
 * @typedef {object} Row
 * @property {number} number
 * @property {"open" | "dismissed" | "auto_dismissed" | "fixed"} state
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {string | null} fixedAt
 * @property {Severity} severity
 * @property {string} ecosystem
 * @property {string} package
 * @property {string} manifest
 * @property {"runtime" | "development" | "unknown"} scope
 * @property {"direct" | "transitive" | "unknown"} relationship
 * @property {string} ghsa
 * @property {string | null} cve
 * @property {{version: string, score: number} | null} [cvss]
 * @property {string} range
 * @property {string | null} patched
 * @property {string} url
 * @property {string} advisoryUrl
 * @property {"bump" | "migration" | "decision"} approach
 * @property {string} reason
 * @property {string | null} installed
 * @property {string | null} source
 * @property {string | null} target
 * @property {string[]} files
 * @property {string} project
 * @property {string} projectName
 * @property {string} repo
 * @property {string} repoId
 * @property {string} token
 * @property {Action} action
 * @property {Work | null} work
 * @property {Work[]} previous
 * @property {Work[]} candidates
 * @property {string[]} covers
 * @property {boolean} canPrepare
 * @property {boolean} canPlan
 */

/**
 * @typedef {object} Coverage
 * @property {string} id
 * @property {string} name
 * @property {string | null} repo
 * @property {"ready" | "never" | "disabled" | "unmapped" | "denied" | "incomplete" | "rate_limit"} state
 * @property {string | null} attemptedAt
 * @property {string | null} syncedAt
 * @property {string | null} retryAt
 * @property {string | null} message
 */

/**
 * @typedef {{ ghsa: string, cve: string | null, occurrences: Row[] }} Vulnerability
 * @typedef {{ connector: "ready" | "missing" | "outdated" | "disconnected", projects: Coverage[], vulnerabilities: Vulnerability[] }} List
 * @typedef {{ ok: boolean, message: string, href: string | null }} Prepared
 * @typedef {{ query: string, state: string, severity: string, scope: string, action: string, pr: string, group: string }} Filters
 * @typedef {{ key: string, title: string, rows: [Row, ...Row[]] }} Group
 * @typedef {{ approach: Approach, token: string }} Confirming
 * @typedef {{ error: boolean, text: string }} Note
 */

/** @type {Filters} */
const DEFAULTS = {
  query: "",
  state: "open",
  severity: "",
  scope: "",
  action: "",
  pr: "",
  group: "vulnerability",
};

/** The task events that can change a linked task's stage, status, gate, review or PR. */
const TASK_EVENTS = /** @type {EventType[]} */ ([
  "task.created",
  "task.stage_changed",
  "task.status_changed",
  "task.cancelled",
  "task.reopened",
  "task.resolved",
  "pr.updated",
  "gate.finished",
  "review.submitted",
  "spec.frozen",
]);

const SEVERITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };
/** A scope GitHub does not know may still ship, so it sorts before development. */
const SCOPE_RANK = { runtime: 0, unknown: 1, development: 2 };
const SEVERITY_TEXT = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };
const SCOPE_TEXT = { runtime: "runtime", development: "development", unknown: "scope unknown" };
const RELATION_TEXT = { direct: "direct", transitive: "transitive", unknown: "path unknown" };
const STATE_TEXT = {
  open: "Open",
  fixed: "Fixed",
  dismissed: "Dismissed",
  auto_dismissed: "Auto-dismissed",
};
const APPROACH_TEXT = {
  bump: "Version bump",
  migration: "Migration",
  decision: "Needs a decision",
};
/** @type {Record<string, string>} */
const CI_TEXT = {
  passing: "CI passing",
  failing: "CI failing",
  pending: "CI running",
  unknown: "CI unknown",
};
/** @type {Record<string, string>} */
const GATE_TEXT = { passing: "Gate passing", failing: "Gate failing", running: "Gate running" };

const ACTION_OPTIONS = /** @type {[string, string][]} */ ([
  ["", "Any"],
  ["bump", "Prepare version bump"],
  ["migration", "Plan migration"],
  ["decision", "Needs a decision"],
  ["confirm", "Confirm a PR"],
  ["existing", "Linked work"],
  ["reconsider", "Review scope"],
  ["verification", "Awaiting GitHub"],
  ["replan", "Plan again"],
  ["closed", "Closed"],
]);

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
*, *::before, *::after { box-sizing: border-box; }
:host { display: grid; gap: 1.75rem; min-width: 0; container-type: inline-size; }
[hidden] { display: none !important; }
h3, h4, p, ul, dl { margin: 0; }
ul { padding: 0; list-style: none; }
a { color: inherit; text-decoration: underline 1px; text-underline-offset: 0.2em; }
.vh { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.go { color: var(--go-text); }
.hold { color: var(--hold-text); font-weight: 700; }
.button[aria-disabled="true"] { background: var(--surface-2); color: var(--text-quiet); cursor: not-allowed; }
.button[data-variant="text"][aria-disabled="true"] { background: none; text-decoration-color: var(--text-faint); }
.top { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem 1.5rem; }
.notices { display: grid; gap: 1.25rem; max-width: 52rem; }
.notices:empty { display: none; }
.gaps { display: grid; border-top: 1px solid var(--line); }
.gaps > li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.25rem 1.25rem;
  padding-block: 0.65rem;
  border-bottom: 1px solid var(--line);
  font-size: var(--fs-card);
}
.gaps .what { flex: 1 1 18rem; min-width: 0; overflow-wrap: anywhere; }
.empty { display: grid; justify-items: start; gap: 0.6rem; max-width: 40rem; }
.empty h3 { font-size: var(--fs-object); font-weight: 700; line-height: 1.25; }
.filters {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr)) minmax(0, 1.4fr) minmax(0, 1.2fr) minmax(9rem, 1.2fr);
  gap: 1rem 1.25rem;
  align-items: end;
}
.filters .search { grid-column: 1 / -1; max-width: 34rem; }
.filters .label { font-size: var(--fs-meta); }
.filters .more { display: none; }
.counts { display: flex; align-items: baseline; gap: 1.25rem; margin-top: -0.75rem; }
.counts:has(.count:empty) { display: none; }
.groups { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.75rem; }
.group { --branch: 1.75rem; --inset: 1.25rem; }
h3.head { font: inherit; }
[data-sev="critical"] { --rule-w: 6px; --rule-c: var(--hold); --sev-c: var(--hold-text); }
[data-sev="high"] { --rule-w: 3px; --rule-c: var(--hold); --sev-c: var(--hold-text); }
[data-sev="medium"] { --rule-w: 2px; --rule-c: var(--text); --sev-c: var(--text); }
[data-sev="low"] { --rule-w: 1px; --rule-c: var(--text-faint); --sev-c: var(--text-quiet); }
.disclose {
  display: grid;
  grid-template-columns: 0.5rem minmax(0, 1fr) auto;
  align-items: baseline;
  gap: 0.25rem 0.75rem;
  width: 100%;
  min-height: var(--target);
  padding: 0.85rem 1rem 0.85rem calc(var(--inset) - 0.25rem - var(--rule-w));
  border: 0;
  border-left: var(--rule-w) solid var(--rule-c);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.disclose::before, .toggle::before {
  justify-self: start;
  width: 0;
  height: 0;
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  border-left: 5px solid currentColor;
  content: "";
  translate: 0 -0.1em;
}
.disclose[aria-expanded="true"]::before, .toggle[aria-expanded="true"]::before {
  border-top: 5px solid currentColor;
  border-right: 4px solid transparent;
  border-bottom: 0;
  border-left: 4px solid transparent;
}
.name {
  font-family: var(--mono);
  font-size: var(--fs-object);
  font-stretch: 80%;
  font-variant-ligatures: none;
  font-weight: 700;
  line-height: 1.25;
  overflow-wrap: anywhere;
}
.summary {
  grid-column: 2 / -1;
  display: flex;
  flex-wrap: wrap;
  gap: 0.15rem 1.25rem;
  color: var(--text-quiet);
  font-size: var(--fs-meta);
  overflow-wrap: anywhere;
}
.risk { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.2rem 0.8rem; }
.versions { display: grid; gap: 0.1rem; }
.cols, .line {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 0.85fr) minmax(0, 0.9fr) minmax(0, 1.5fr);
  gap: 0.35rem 1.5rem;
  align-items: baseline;
}
.affected { margin-inline: var(--inset) 1rem; }
.cols {
  padding: 0.85rem 0 0.4rem calc(var(--branch) - 1px);
  border-left: 1px solid var(--line);
  color: var(--text-quiet);
  font-size: var(--fs-meta);
}
.cols > :first-child { padding-left: 1.25rem; }
.occurrence {
  position: relative;
  margin-left: var(--branch);
  padding-bottom: 0.75rem;
  font-size: var(--fs-card);
}
.line { border-top: 1px solid var(--line); padding-top: 0.75rem; }
/* The guide ends at the last project toggle, not at the bottom of its details. */
.occurrence::before, .occurrence::after {
  content: "";
  position: absolute;
  left: calc(-1 * var(--branch));
}
.occurrence::before { top: 0; bottom: 0; border-left: 1px solid var(--line); }
.occurrence:last-child::before { height: 1.5rem; }
.occurrence::after {
  top: 1.5rem;
  width: calc(var(--branch) - 0.5rem);
  border-top: 1px solid var(--line);
}
.toggle {
  display: grid;
  grid-template-columns: 0.5rem minmax(0, 1fr);
  align-items: baseline;
  gap: 0 0.75rem;
  min-height: var(--target);
  padding: 0;
  border: 0;
  background: none;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.who, .ident { display: grid; gap: 0.1rem; min-width: 0; overflow-wrap: anywhere; }
.ident strong { font-weight: 700; }
.sev { color: var(--sev-c); font-weight: 700; }
.sevcell { display: grid; gap: 0.1rem; }
.mono { overflow-wrap: anywhere; }
.next { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 1rem; min-width: 0; }
.detail {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1rem;
  max-width: 48rem;
  margin: 0.85rem 0 0.5rem 1.25rem;
  padding-left: 1rem;
  border-left: 2px solid var(--line);
}
.detail:has(.confirm) { padding-left: 0; border: 0; }
.detail .button { white-space: normal; overflow-wrap: anywhere; }
.detail .kv > div { grid-template-columns: 8.5rem minmax(0, 1fr); }
.detail .kv dd > * + * { margin-left: 0.75rem; }
.detail .kv dd > p { margin: 0.25rem 0 0; }
.detail .kv dd > p + p, .detail .kv dd > ul { margin-left: 0; }
.list { display: grid; gap: 0.25rem; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem 1.5rem; }
.confirm {
  display: grid;
  gap: 1rem;
  max-width: 46rem;
  padding: 1.25rem 1.5rem 1.4rem;
  border-left: 4px solid var(--text);
  background: var(--surface);
}
.confirm h4 { font-size: var(--fs-object); font-weight: 700; line-height: 1.25; }
.confirm h4:focus { outline: none; }
.confirm h4:focus-visible { outline: 3px solid currentColor; outline-offset: 4px; }
.candidates { display: grid; border-top: 1px solid var(--line); }
.candidates > li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem 1.5rem;
  padding-block: 0.6rem;
  border-bottom: 1px solid var(--line);
}
.note { font-size: var(--fs-card); }
@container (max-width: 60rem) {
  .filters { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@container (max-width: 46rem) {
  .cols { display: none; }
  .group { --inset: 1rem; --branch: 1.25rem; }
  .affected { margin-right: 0; }
  .line { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "who sev" "versions versions" "next next"; gap: 0.5rem 1rem; border: 0; }
  .occurrence + .occurrence .line { border-top: 1px solid var(--line); }
  .disclose { grid-template-columns: 0.5rem minmax(0, 1fr); }
  .risk { grid-column: 2; }
  .who { grid-area: who; }
  .sevcell { grid-area: sev; justify-items: end; text-align: right; }
  .next { grid-area: next; padding-left: 1.25rem; }
  .versions { grid-area: versions; padding-left: 1.25rem; }
  .versions .mono::before { content: "Installed: " / ""; color: var(--text-quiet); }
  .detail .kv > div { grid-template-columns: minmax(0, 1fr); gap: 0.1rem; }
  .confirm { padding: 1rem; }
  .confirm .actions > .button:not([data-variant]) { width: 100%; }
  .filters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .filters .more { display: block; min-height: var(--target); }
  .more[aria-expanded="false"] ~ .optional { display: none; }
}
@container (max-width: 30rem) {
  .line { grid-template-columns: minmax(0, 1fr); grid-template-areas: "who" "sev" "versions" "next"; }
  .sevcell { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.5rem; padding-left: 1.25rem; }
  .detail { margin-left: 0.25rem; padding-left: calc(1rem - 2px); }
  .next .button { white-space: normal; text-align: left; }
}
`);

/** A github.com link GitHub or the connector supplied; anything else is shown as text. */
const GITHUB_URL = /^https:\/\/github\.com\/[^\s]*$/;
/** A path inside the app: one leading slash, no scheme, host or backslash. */
const LOCAL_PATH = /^\/(?![/\\])[^\s\\]*$/;

/**
 * @param {number} count
 * @param {string} one
 * @param {string} [many]
 */
const plural = (count, one, many = `${one}s`) => `${String(count)} ${count === 1 ? one : many}`;

/** @param {string} at */
const when = (at) =>
  new Date(at).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/** @param {string} at */
const day = (at) =>
  new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/** @param {number} count */
const issueCount = (count) => plural(count, "vulnerability", "vulnerabilities");
/** @param {Row} row */
const packageOf = (row) => `${row.ecosystem} / ${row.package}`;

/** The action belongs to one project and repository, not to the whole vulnerability. */
const keyOf = (/** @type {Row} */ row) => `${row.project}/${row.repoId}/${String(row.number)}`;

/** Critical before high, runtime before development, then oldest first. */
function compareRows(/** @type {Row} */ a, /** @type {Row} */ b) {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    SCOPE_RANK[a.scope] - SCOPE_RANK[b.scope] ||
    a.createdAt.localeCompare(b.createdAt) ||
    a.projectName.localeCompare(b.projectName) ||
    a.number - b.number
  );
}

/**
 * Filter affected dependencies before counting a vulnerability or summarizing its risk.
 * The task tab already has its own scope and includes closed occurrences.
 * @param {Vulnerability[]} vulnerabilities
 * @param {Filters | null} filters
 */
function groupRows(vulnerabilities, filters) {
  /** @type {Map<string, Group>} */
  const groups = new Map();
  const byPackage = filters?.group === "package";
  const projects = new Set();
  let count = 0;
  for (const issue of vulnerabilities) {
    let visible = false;
    for (const row of issue.occurrences) {
      if (filters && !matches(row, filters)) continue;
      visible = true;
      projects.add(row.project);
      const title = byPackage ? packageOf(row) : (issue.cve ?? issue.ghsa);
      const key = `${byPackage ? "p" : "v"}:${title}`;
      const group = groups.get(key);
      if (group === undefined) groups.set(key, { key, title, rows: [row] });
      else group.rows.push(row);
    }
    if (visible) count++;
  }
  const ordered = [...groups.values()];
  for (const group of ordered) group.rows.sort(compareRows);
  ordered.sort((a, b) => compareRows(a.rows[0], b.rows[0]));
  return { groups: ordered, count, projects: projects.size };
}

/** @param {Row} row @param {Filters} filters */
function matches(row, filters) {
  if (filters.state === "open" && row.state !== "open") return false;
  if (filters.state === "fixed" && row.state !== "fixed") return false;
  if (filters.state === "dismissed" && row.state !== "dismissed" && row.state !== "auto_dismissed")
    return false;
  if (filters.severity !== "" && row.severity !== filters.severity) return false;
  if (filters.scope !== "" && row.scope !== filters.scope) return false;
  if (filters.action !== "" && row.action !== filters.action) return false;
  const pr = row.work?.pr ?? null;
  if (filters.pr === "with" && pr === null) return false;
  if (filters.pr === "without" && (pr !== null || row.candidates.length > 0)) return false;
  if (filters.pr === "failing" && pr?.ci !== "failing") return false;
  if (filters.pr === "uncertain" && row.candidates.length === 0) return false;
  const query = filters.query.trim().toLowerCase();
  if (query === "") return true;
  const text = [
    row.ecosystem,
    row.package,
    row.projectName,
    row.project,
    row.repo,
    row.manifest,
    row.ghsa,
    row.cve ?? "",
  ]
    .join("\n")
    .toLowerCase();
  return query.split(/\s+/).every((word) => text.includes(word));
}

/** @param {Filters} filters */
const filtered = (filters) =>
  /** @type {(keyof Filters)[]} */ (Object.keys(DEFAULTS)).some(
    (key) => key !== "group" && filters[key].trim() !== DEFAULTS[key],
  );

/** Whether the confirmed step is still one the row offers. */
function allowed(/** @type {Row} */ row, /** @type {Approach} */ approach) {
  if (approach === "plan") return row.canPlan;
  if (approach === "bump")
    return (
      row.canPrepare &&
      row.approach === "bump" &&
      (row.action === "bump" || row.action === "replan")
    );
  return row.canPrepare && row.action === "confirm" && row.candidates.some((c) => c.pr !== null);
}

/**
 * The controls built once. The tab has only the notices, the body and its link to the view.
 * @typedef {object} Ui
 * @property {Node[]} roots
 * @property {HTMLElement} notices
 * @property {HTMLElement} body
 * @property {HTMLParagraphElement | null} status
 * @property {HTMLButtonElement | null} sync
 * @property {HTMLInputElement | null} search
 * @property {Map<keyof Filters, HTMLSelectElement>} selects
 * @property {HTMLButtonElement | null} clear
 * @property {HTMLButtonElement | null} more
 * @property {HTMLParagraphElement | null} count
 */

class Security extends HTMLElement {
  /** @type {"view" | "tab"} */
  #mode;
  /** @type {PluginUiHost | null} */
  #fctry = null;
  /** @type {string | null} The project in scope: the sidebar's (view) or the task's (tab). */
  #project = null;
  /** @type {string | null} */
  #task = null;
  #taskStamp = "";
  /** @type {List | null} */
  #list = null;
  /** @type {string | null} */
  #loadError = null;
  #loading = false;
  #seq = 0;
  /** @type {Set<string>} Scopes being synced: a project id, or "" for the whole scope. */
  #syncing = new Set();
  /** @type {string | null} */
  #syncError = null;
  /** @type {Filters} */
  #filters = { ...DEFAULTS };
  /** @type {Map<string, boolean>} */
  #groupsOpen = new Map();
  /** @type {Set<string>} */
  #rowsOpen = new Set();
  /** @type {Map<string, Confirming>} */
  #confirming = new Map();
  /** @type {Set<string>} */
  #preparing = new Set();
  /** @type {Map<string, Note>} */
  #notes = new Map();
  /** @type {(() => void)[]} */
  #stops = [];
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #timer = undefined;
  /** @type {string[]} The `data-focus` keys, in order of preference, to focus after the next render. */
  #focusNext = [];
  #ids = 0;
  /** @type {Ui | null} */
  #ui = null;

  /** @param {"view" | "tab"} mode */
  constructor(mode) {
    super();
    this.#mode = mode;
    this.attachShadow({ mode: "open" });
  }

  /** @param {PluginUiHost} value */
  set fctry(value) {
    const first = this.#fctry === null;
    const changed = this.#fctry !== value;
    this.#fctry = value;
    const root = this.shadowRoot;
    if (root === null) return;
    root.adoptedStyleSheets = [value.styles, sheet];
    if (changed) this.#subscribe();
    if (first) {
      this.#ui = this.build(value);
      root.append(...this.#ui.roots);
      void this.#load();
    }
  }

  /** @param {Project | null} value */
  set project(value) {
    if (this.#mode !== "view") return;
    const id = value?.id ?? null;
    if (id === this.#project) return;
    this.#project = id;
    this.#rescope();
  }

  /** @param {TaskDetail} value */
  set task(value) {
    if (this.#mode !== "tab") return;
    const stamp = value.updated_at;
    if (value.id !== this.#task) {
      this.#task = value.id;
      this.#project = value.project_id;
      this.#taskStamp = stamp;
      this.#rescope();
    } else if (stamp !== this.#taskStamp) {
      this.#taskStamp = stamp;
      this.#schedule();
    }
  }

  connectedCallback() {
    this.#subscribe();
  }

  disconnectedCallback() {
    for (const stop of this.#stops) stop();
    this.#stops = [];
    clearTimeout(this.#timer);
  }

  /** @returns {PluginUiHost} */
  get #host() {
    if (this.#fctry === null) throw new Error("fctry is not set yet");
    return this.#fctry;
  }

  /** A new scope drops what the old one showed, so no row of another project stays visible. */
  #rescope() {
    this.#seq += 1;
    this.#list = null;
    this.#loadError = null;
    this.#syncError = null;
    this.#confirming.clear();
    this.#notes.clear();
    if (this.#fctry === null) return;
    this.#render();
    void this.#load();
  }

  #subscribe() {
    for (const stop of this.#stops) stop();
    this.#stops = [];
    const fctry = this.#fctry;
    if (fctry === null || !this.isConnected) return;
    const onTask = (/** @type {FactoryEvent} */ event) => {
      if (this.#relevant(event)) this.#schedule();
    };
    const onAccess = (/** @type {FactoryEvent} */ event) => {
      // Redact private rows immediately, even while a previous request is still in flight.
      if (this.#inScope(event.projectId)) this.#rescope();
    };
    this.#stops = [
      fctry.on("github-security.changed", (event) => {
        if (this.#inScope(event.projectId)) this.#schedule();
      }),
      fctry.on("project.added", (event) => {
        if (this.#inScope(event.projectId)) this.#schedule();
      }),
      fctry.on("project.removed", onAccess),
      fctry.on("github.access_changed", onAccess),
      ...TASK_EVENTS.map((type) => fctry.on(type, onTask)),
    ];
  }

  /** @param {string | null} projectId */
  #inScope(projectId) {
    return this.#project === null || projectId === null || projectId === this.#project;
  }

  /** Whether a task event touches a task the rows link to, or may bring new work in scope. */
  #relevant(/** @type {FactoryEvent} */ event) {
    const id = event.taskId;
    if (id === null) return false;
    if (id === this.#task) return true;
    if (event.type === "task.created" || event.type === "pr.updated")
      return this.#inScope(event.projectId);
    for (const { occurrences } of this.#list?.vulnerabilities ?? []) {
      for (const row of occurrences) {
        if (
          row.work?.id === id ||
          row.previous.some((w) => w.id === id) ||
          row.candidates.some((w) => w.id === id)
        )
          return true;
      }
    }
    return false;
  }

  #schedule() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#load(), RELOAD_MS);
  }

  #scope() {
    /** @type {{ project?: string, task?: string }} */
    const input = {};
    if (this.#project !== null) input.project = this.#project;
    if (this.#task !== null) input.task = this.#task;
    return input;
  }

  async #load() {
    const fctry = this.#fctry;
    if (fctry === null) return;
    clearTimeout(this.#timer);
    const seq = (this.#seq += 1);
    this.#loading = true;
    this.#renderStatus();
    if (this.#list === null) this.#renderList();
    try {
      const list = /** @type {List} */ (await fctry.rpc("github-security.list", this.#scope()));
      if (seq !== this.#seq) return;
      this.#list = list;
      this.#loadError = null;
    } catch (error) {
      if (seq !== this.#seq) return;
      // An unsuccessful read cannot vouch for the previous account's access.
      this.#list = null;
      this.#confirming.clear();
      this.#loadError = fctry.errorText(error);
    }
    this.#loading = false;
    this.#render();
  }

  /**
   * Syncs the whole scope, or one project of it (a retry).
   * @param {string | null} project
   */
  async #sync(project) {
    const fctry = this.#fctry;
    const key = project ?? "";
    if (fctry === null || this.#syncing.has(key) || this.#list?.connector !== "ready") return;
    this.#syncing.add(key);
    this.#syncError = null;
    this.#render();
    const whole = this.#task === null && (project === null || project === this.#project);
    const seq = (this.#seq += 1);
    this.#loading = false;
    try {
      const input = project === null ? this.#syncScope() : { project };
      const list = /** @type {List} */ (await fctry.rpc("github-security.sync", input));
      if (!whole) {
        // A sync always answers for a project, not a task tab or the whole All projects view.
        this.#syncing.delete(key);
        await this.#load();
        return;
      }
      if (seq === this.#seq) {
        this.#list = list;
        this.#loadError = null;
      }
    } catch (error) {
      if (seq === this.#seq) this.#syncError = fctry.errorText(error);
    }
    this.#syncing.delete(key);
    this.#render();
  }

  #syncScope() {
    /** @type {{ project?: string }} */
    const input = {};
    if (this.#project !== null) input.project = this.#project;
    return input;
  }

  /**
   * Runs a confirmed step. A refusal reads the list again, so the revised recommendation shows.
   * @param {string} key
   * @param {Approach} approach
   * @param {number | null} pull
   */
  async #prepare(key, approach, pull) {
    const fctry = this.#fctry;
    const row = this.#row(key);
    if (fctry === null || row === null || this.#preparing.has(key) || !allowed(row, approach))
      return;
    const scope = this.#project;
    const task = this.#task;
    this.#preparing.add(key);
    this.#notes.delete(key);
    this.#confirming.set(key, { approach, token: row.token });
    this.#renderList();
    /** @type {{ project: string, number: number, token: string, approach: Approach, pull?: number }} */
    const input = { project: row.project, number: row.number, token: row.token, approach };
    if (pull !== null) input.pull = pull;
    try {
      const result = /** @type {Prepared} */ (await fctry.rpc("github-security.prepare", input));
      this.#preparing.delete(key);
      if (!this.isConnected || scope !== this.#project || task !== this.#task) return;
      if (result.ok) {
        this.#confirming.delete(key);
        if (result.href !== null && LOCAL_PATH.test(result.href)) {
          this.#renderList();
          fctry.navigate(result.href);
          return;
        }
        this.#notes.set(key, { error: false, text: result.message });
        this.#focusNext = [`toggle:${key}`];
      } else {
        this.#notes.set(key, { error: true, text: result.message });
      }
      await this.#load();
      return;
    } catch (error) {
      this.#preparing.delete(key);
      this.#notes.set(key, { error: true, text: fctry.errorText(error) });
    }
    this.#renderList();
  }

  /** @param {string} key */
  #row(key) {
    for (const { occurrences } of this.#list?.vulnerabilities ?? []) {
      const row = occurrences.find((item) => keyOf(item) === key);
      if (row) return row;
    }
    return null;
  }

  /**
   * The static structure: the toolbar of the view exists once and keeps its identity.
   * @param {PluginUiHost} fctry
   * @returns {Ui}
   */
  build(fctry) {
    const { el } = fctry;
    const notices = el("div", { className: "notices" });
    const body = el("div", { className: "body" });
    if (this.#mode === "tab") {
      const open = el("button", {
        className: "button",
        "data-variant": "text",
        type: "button",
        textContent: "Open the Security view",
        onclick: () => {
          const project = this.#project;
          fctry.navigate(
            project === null ? VIEW_PATH : `${VIEW_PATH}?project=${encodeURIComponent(project)}`,
          );
        },
      });
      return {
        roots: [notices, body, el("p", {}, open)],
        notices,
        body,
        status: null,
        sync: null,
        search: null,
        selects: new Map(),
        clear: null,
        more: null,
        count: null,
      };
    }

    const status = el("p", { className: "meta", role: "status" });
    const sync = el("button", {
      className: "button",
      type: "button",
      textContent: "Sync now",
      onclick: () => void this.#sync(null),
    });
    const search = el("input", {
      id: "search",
      className: "control",
      type: "search",
      autocomplete: "off",
      spellcheck: false,
      enterKeyHint: "search",
      placeholder: "Package, project, manifest, GHSA or CVE",
      oninput: () => {
        this.#filters.query = search.value;
        this.#renderList();
      },
    });
    /** @type {Map<keyof Filters, HTMLSelectElement>} */
    const selects = new Map();
    /**
     * @param {keyof Filters} key
     * @param {string} label
     * @param {[string, string][]} options
     */
    const select = (key, label, options) => {
      const control = el(
        "select",
        {
          id: `filter-${key}`,
          className: "control",
          onchange: () => {
            this.#filters[key] = control.value;
            this.#renderList();
          },
        },
        ...options.map(([value, text]) => el("option", { value, textContent: text })),
      );
      control.value = DEFAULTS[key];
      selects.set(key, control);
      return el(
        "div",
        { className: key === "group" ? "field" : "field optional" },
        el("label", { className: "label", htmlFor: control.id, textContent: label }),
        el("span", { className: "select" }, control),
      );
    };
    const clear = el("button", {
      className: "button clear",
      "data-variant": "text",
      type: "button",
      textContent: "Clear filters",
      hidden: true,
      onclick: () => this.#clearFilters(),
    });
    const more = el("button", {
      type: "button",
      className: "button more",
      "data-variant": "text",
      "aria-expanded": "false",
      "aria-controls": "filter-state filter-severity filter-scope filter-action filter-pr",
      textContent: "Filters",
      onclick: () =>
        more.setAttribute("aria-expanded", String(more.getAttribute("aria-expanded") !== "true")),
    });
    const filters = el(
      "form",
      {
        className: "filters",
        role: "search",
        "aria-label": "Filter vulnerabilities",
        onsubmit: (/** @type {SubmitEvent} */ event) => {
          event.preventDefault();
        },
      },
      el(
        "div",
        { className: "field search" },
        el("label", { className: "label", htmlFor: "search", textContent: "Search" }),
        search,
      ),
      more,
      select("state", "State", [
        ["open", "Open"],
        ["fixed", "Fixed"],
        ["dismissed", "Dismissed"],
        ["all", "All states"],
      ]),
      select("severity", "Severity", [
        ["", "Any"],
        ["critical", "Critical"],
        ["high", "High"],
        ["medium", "Medium"],
        ["low", "Low"],
      ]),
      select("scope", "Scope", [
        ["", "Any"],
        ["runtime", "Runtime"],
        ["development", "Development"],
        ["unknown", "Unknown"],
      ]),
      select("action", "Next action", ACTION_OPTIONS),
      select("pr", "Pull request", [
        ["", "Any"],
        ["with", "Has a PR"],
        ["without", "No PR"],
        ["failing", "CI failing"],
        ["uncertain", "Unconfirmed match"],
      ]),
      select("group", "Group by", [
        ["vulnerability", "Vulnerability"],
        ["package", "Package"],
      ]),
    );
    const count = el("p", { className: "meta count", role: "status" });
    return {
      roots: [
        el("div", { className: "top" }, sync, status),
        notices,
        filters,
        el("div", { className: "counts" }, count, clear),
        body,
      ],
      more,
      notices,
      body,
      status,
      sync,
      search,
      selects,
      clear,
      count,
    };
  }

  #clearFilters() {
    const ui = this.#ui;
    if (ui === null) return;
    const group = this.#filters.group;
    this.#filters = { ...DEFAULTS, group };
    if (ui.search !== null) ui.search.value = "";
    for (const [key, control] of ui.selects) control.value = this.#filters[key];
    this.#renderList();
    ui.search?.focus();
  }

  #render() {
    this.#renderStatus();
    this.#renderNotices();
    this.#renderList();
  }

  /** The refresh line and the `Sync now` button of the view. */
  #renderStatus() {
    const ui = this.#ui;
    if (ui === null || ui.status === null || ui.sync === null) return;
    const list = this.#list;
    const syncing = this.#syncing.has("");
    const ready = list?.connector === "ready";
    if (ui.search?.form)
      ui.search.form.hidden = !ready || !list?.projects.some((p) => p.state === "ready");
    ui.sync.setAttribute("aria-disabled", String(!ready || syncing));
    ui.sync.textContent = syncing ? "Syncing" : "Sync now";
    if (list === null) {
      ui.status.textContent = this.#loading ? "Loading vulnerabilities." : "";
      return;
    }
    if (syncing) {
      ui.status.textContent = "Reading dependency vulnerabilities from GitHub.";
      return;
    }
    const synced = list.projects
      .map((project) => project.syncedAt)
      .filter((at) => at !== null)
      .sort();
    const oldest = synced[0];
    ui.status.textContent =
      oldest === undefined
        ? "No successful refresh yet."
        : list.projects.length === 1
          ? `Last successful refresh ${when(oldest)}.`
          : `Oldest successful refresh ${when(oldest)}, across ${plural(synced.length, "project")}.`;
  }

  /** The connector, sync and per-project problems; the main empty state lives in the list. */
  #renderNotices() {
    const ui = this.#ui;
    if (ui === null) return;
    const { el } = this.#host;
    /** @type {Node[]} */
    const parts = [];
    if (this.#loadError !== null) {
      parts.push(
        el(
          "div",
          { className: "actions" },
          el("p", { className: "error", role: "alert", textContent: this.#loadError }),
          this.#button("Retry", "retry:load", () => void this.#load()),
        ),
      );
    }
    if (this.#syncError !== null) {
      parts.push(el("p", { className: "error", role: "alert", textContent: this.#syncError }));
    }
    const list = this.#list;
    if (list !== null) {
      // Without rows the list shows the connector problem as its empty state.
      if (list.connector !== "ready" && list.vulnerabilities.length > 0)
        parts.push(this.#connector(list));
      const gaps = list.connector === "ready" ? this.#gaps(list) : null;
      if (gaps !== null) parts.push(gaps);
    }
    this.#swap(ui.notices, parts);
  }

  /** @param {List} list */
  #connector(list) {
    const { el } = this.#host;
    const text = {
      missing: [
        "GitHub plugin missing",
        "Dependency vulnerabilities are read through the GitHub plugin. Add and enable it, then return here.",
        "Open the GitHub plugin",
        GITHUB_PLUGIN,
      ],
      outdated: [
        "GitHub plugin too old",
        "This version of the GitHub plugin cannot read Dependabot alerts. Update it, then return here.",
        "Open the GitHub plugin",
        GITHUB_PLUGIN,
      ],
      disconnected: [
        "Not connected",
        "Connect or renew your token in the GitHub settings to read Dependabot alerts.",
        "Open GitHub settings",
        GITHUB_SETTINGS,
      ],
      ready: ["", "", "", ""],
    }[list.connector];
    const [title, sentence, label, path] = text;
    return el(
      "div",
      { className: "empty" },
      el("h3", { textContent: title }),
      el("p", { textContent: sentence }),
      this.#button(label ?? "", `connector:${list.connector}`, () => {
        this.#host.navigate(path ?? GITHUB_SETTINGS);
      }),
    );
  }

  /** Projects with incomplete vulnerability coverage and how to restore it. */
  #gaps(/** @type {List} */ list) {
    const { el } = this.#host;
    const gaps = list.projects.filter((project) => project.state !== "ready");
    if (gaps.length === 0) return null;
    return el(
      "section",
      { className: "field", "aria-labelledby": "gaps-title" },
      el("h3", {
        id: "gaps-title",
        className: "label",
        textContent:
          gaps.length === 1 && list.projects.length === 1
            ? "Incomplete vulnerability coverage"
            : `${plural(gaps.length, "project")} not covered`,
      }),
      el(
        "ul",
        { className: "gaps" },
        ...gaps.map((project) => {
          const syncing = this.#syncing.has(project.id) || this.#syncing.has("");
          const retry = this.#button(
            syncing ? "Syncing" : project.state === "never" ? `Sync ${project.name}` : "Retry",
            `retry:${project.id}`,
            () => void this.#sync(project.id),
            { disabled: syncing, label: `Retry ${project.name}` },
          );
          const settings = this.#button(
            "Open GitHub settings",
            `settings:${project.id}`,
            () => {
              this.#host.navigate(`${GITHUB_SETTINGS}?project=${encodeURIComponent(project.id)}`);
            },
            { label: `Open GitHub settings for ${project.name}` },
          );
          const attempted =
            project.attemptedAt === null ? "" : ` Last attempt ${when(project.attemptedAt)}.`;
          const sentence = {
            never: "Not synced yet.",
            disabled: "Dependabot alerts are off for this project in the GitHub settings.",
            unmapped: "No GitHub repository is mapped to this project.",
            denied: "Not authorized: the GitHub token cannot read Dependabot alerts here.",
            incomplete: "Last sync incomplete, so vulnerabilities may be missing.",
            rate_limit:
              project.retryAt === null
                ? "Last sync incomplete: GitHub limited the requests."
                : `Last sync incomplete: GitHub limits requests until ${when(project.retryAt)}.`,
            ready: "",
          }[project.state];
          const hold = project.state === "denied" || project.state === "incomplete";
          return el(
            "li",
            {},
            el(
              "p",
              { className: "what" },
              el("strong", { textContent: project.name }),
              " ",
              el("span", { className: hold ? "hold" : "", textContent: sentence }),
              project.message === null ? null : ` ${project.message}`,
              el("span", { className: "meta", textContent: attempted }),
            ),
            project.state === "disabled" || project.state === "unmapped" ? settings : retry,
            project.state === "denied" ? settings : null,
          );
        }),
      ),
    );
  }

  #renderList() {
    this.#renderBody();
    // A requested focus applies to the render it was asked for only.
    this.#focusNext = [];
  }

  #renderBody() {
    const ui = this.#ui;
    const list = this.#list;
    if (ui === null) return;
    if (list === null) {
      const { el } = this.#host;
      const loading = this.#mode === "tab" && this.#loading;
      this.#swap(
        ui.body,
        loading
          ? [
              el("p", {
                className: "meta",
                role: "status",
                textContent: "Loading vulnerabilities.",
              }),
            ]
          : [],
      );
      if (ui.count !== null) ui.count.textContent = "";
      return;
    }
    if (this.#mode === "tab") {
      this.#swap(ui.body, this.#tabBody(list));
      return;
    }
    const filters = this.#filters;
    const { groups, count, projects } = groupRows(list.vulnerabilities, filters);
    const active = filtered(filters);
    if (ui.more) {
      let n = 0;
      for (const key of ui.selects.keys())
        if (key !== "group" && filters[key] !== DEFAULTS[key]) n++;
      ui.more.textContent = n === 0 ? "Filters" : `Filters (${String(n)})`;
    }
    if (ui.clear !== null) ui.clear.hidden = !active;
    if (ui.count !== null) {
      ui.count.textContent =
        count === 0 ? "" : `${issueCount(count)} in ${plural(projects, "project")}.`;
    }
    if (groups.length === 0) {
      this.#swap(ui.body, [this.#empty(list, active)]);
      return;
    }
    const { el } = this.#host;
    const open = groups.length <= 2;
    this.#swap(ui.body, [
      el("div", { className: "groups" }, ...groups.map((group) => this.#group(group, open))),
    ]);
  }

  /**
   * Why nothing shows, in the order that matters: no connector, no access, a filter, an
   * incomplete sync, nothing synced, then truly no open vulnerabilities.
   * @param {List} list
   * @param {boolean} active
   */
  #empty(list, active) {
    const { el } = this.#host;
    if (list.connector !== "ready") return this.#connector(list);
    const states = new Set(list.projects.map((project) => project.state));
    /** @param {string} title @param {string} sentence @param {Node | null} [action] */
    const empty = (title, sentence, action = null) =>
      el(
        "div",
        { className: "empty" },
        el("h3", { textContent: title }),
        el("p", { textContent: sentence }),
        action,
      );
    if (states.size === 1 && states.has("denied"))
      return empty(
        "Not authorized",
        "The GitHub token cannot read Dependabot alerts for this scope. Grant Dependabot alerts read access, then retry.",
        this.#button("Open GitHub settings", "empty:settings", () => {
          this.#host.navigate(GITHUB_SETTINGS);
        }),
      );
    if (active && states.has("ready"))
      return empty(
        "No matches",
        "No vulnerability matches the search and filters.",
        this.#button("Clear filters", "empty:clear", () => this.#clearFilters()),
      );
    if (states.has("incomplete") || states.has("rate_limit"))
      return empty(
        "Last sync incomplete",
        "GitHub returned incomplete data. Missing vulnerabilities are not treated as fixed. Retry the projects listed above.",
      );
    if (states.has("never"))
      return empty(
        "Not synced yet",
        "Sync now or wait for the next scheduled refresh.",
        this.#button("Sync now", "empty:sync", () => void this.#sync(null)),
      );
    if (list.projects.length === 0 || !states.has("ready"))
      return empty(
        "No projects enabled",
        "Turn on Dependabot alerts for a project with a GitHub repository in the GitHub settings.",
        this.#button("Open GitHub settings", "empty:settings", () => {
          this.#host.navigate(GITHUB_SETTINGS);
        }),
      );
    return empty(
      "No open vulnerabilities",
      "GitHub reports no open dependency vulnerabilities for the synced projects.",
    );
  }

  /** @param {List} list */
  #tabBody(list) {
    const { el } = this.#host;
    if (list.connector !== "ready") return [this.#connector(list)];
    if (list.vulnerabilities.length === 0) {
      if (list.projects.some((project) => project.state !== "ready")) return [];
      return [
        el("p", {
          className: "meta",
          textContent: "No dependency vulnerability is linked to this task.",
        }),
      ];
    }
    const { groups } = groupRows(list.vulnerabilities, null);
    return [el("div", { className: "groups" }, ...groups.map((group) => this.#group(group, true)))];
  }

  /**
   * A vulnerability (or package) with one decision per affected project and manifest.
   * @param {Group} group
   * @param {boolean} openByDefault
   */
  #group(group, openByDefault) {
    const { el } = this.#host;
    const open = this.#groupsOpen.get(group.key) ?? openByDefault;
    const id = this.#id("group");
    const severity = group.rows[0].severity;
    const projects = new Set(group.rows.map((row) => row.project)).size;
    const prs = new Set();
    const byPackage = this.#filters.group === "package";
    const names = new Set();
    const aliases = new Set();
    for (const row of group.rows) {
      if (row.work?.pr) prs.add(`${row.repoId}/${String(row.work.pr.number)}`);
      names.add(byPackage ? (row.cve ?? row.ghsa) : packageOf(row));
      if (!byPackage && row.ghsa !== group.title) aliases.add(row.ghsa);
    }
    const cvss = byPackage ? null : group.rows.find((row) => row.cvss)?.cvss;
    const toggle = el(
      "button",
      {
        className: "disclose",
        type: "button",
        "aria-expanded": String(open),
        "aria-controls": id,
        "data-focus": `group:${group.key}`,
        onclick: () => {
          this.#groupsOpen.set(group.key, !open);
          this.#renderList();
        },
      },
      el("span", { className: "name", textContent: group.title }),
      el(
        "span",
        { className: "risk" },
        el("span", { className: "sev", textContent: SEVERITY_TEXT[severity] }),
        cvss
          ? el("span", {
              className: "meta",
              textContent: `CVSS${cvss.version ? ` ${cvss.version}` : ""} ${cvss.score.toFixed(1)}`,
            })
          : null,
      ),
      el(
        "span",
        { className: "summary" },
        aliases.size ? el("span", { textContent: [...aliases].join(", ") }) : null,
        el("span", { textContent: byPackage ? issueCount(names.size) : [...names].join(", ") }),
        el("span", { textContent: plural(projects, "project") }),
        prs.size ? el("span", { textContent: plural(prs.size, "PR") }) : null,
      ),
    );
    return el(
      "section",
      { className: "group", "data-sev": severity },
      el("h3", { className: "head" }, toggle),
      el(
        "div",
        { id, className: "affected", hidden: !open },
        el(
          "div",
          { className: "cols", "aria-hidden": "true" },
          el("span", {
            textContent: byPackage ? "Project and vulnerability" : "Project and package",
          }),
          el("span", { textContent: "Scope" }),
          el("span", { textContent: "Installed / fix" }),
          el("span", { textContent: "Next action" }),
        ),
        el(
          "ul",
          { className: "rows" },
          ...group.rows.map((row) => this.#occurrence(row, byPackage)),
        ),
      ),
    );
  }

  /**
   * Affected dependency, version evidence and next action.
   * @param {Row} row
   * @param {boolean} byPackage
   */
  #occurrence(row, byPackage) {
    const { el } = this.#host;
    const key = keyOf(row);
    const open = this.#rowsOpen.has(key) || this.#confirming.has(key) || this.#notes.has(key);
    const id = this.#id("occurrence");
    const where = row.manifest === "" ? "manifest unknown" : row.manifest;
    const toggle = el(
      "button",
      {
        className: "toggle",
        type: "button",
        "aria-expanded": String(open),
        "aria-controls": id,
        "data-focus": `toggle:${key}`,
        onclick: () => {
          if (open) {
            this.#rowsOpen.delete(key);
            this.#confirming.delete(key);
            this.#notes.delete(key);
          } else this.#rowsOpen.add(key);
          this.#renderList();
        },
      },
      el(
        "span",
        { className: "ident" },
        el("strong", { textContent: row.projectName }),
        el("span", {
          className: "mono",
          textContent: byPackage ? (row.cve ?? row.ghsa) : packageOf(row),
        }),
        el("span", { className: "meta mono", textContent: where }),
      ),
    );
    return el(
      "li",
      { className: "occurrence", "data-sev": row.severity },
      el(
        "div",
        { className: "line" },
        el("div", { className: "who" }, toggle),
        el(
          "span",
          { className: "sevcell" },
          byPackage
            ? el("span", { className: "sev", textContent: SEVERITY_TEXT[row.severity] })
            : null,
          el("span", { textContent: SCOPE_TEXT[row.scope] }),
          el("span", { className: "meta", textContent: RELATION_TEXT[row.relationship] }),
        ),
        el(
          "span",
          { className: "versions" },
          el(
            "span",
            { className: "mono" },
            el("span", { className: "vh", textContent: "Installed " }),
            row.installed ?? "Unknown",
            row.target ? ` → ${row.target}` : "",
          ),
          row.target
            ? null
            : el("span", {
                className: "meta",
                textContent: row.patched ? `First patch ${row.patched}` : "No patch",
              }),
        ),
        this.#next(row),
      ),
      el("div", { id, className: "detail", hidden: !open }, ...(open ? this.#detail(row) : [])),
    );
  }

  /** The next action of a row, as text and at most one control. */
  #next(/** @type {Row} */ row) {
    const { el } = this.#host;
    const key = keyOf(row);
    const label = `${row.package} in ${row.projectName}, ${row.cve ?? row.ghsa}, ${row.manifest}`;
    /** @param {string} text @param {Approach} approach @param {boolean} enabled */
    const act = (text, approach, enabled) =>
      this.#button(text, `act:${key}`, () => this.#open(key, approach), {
        disabled: !enabled,
        text: true,
        label: `${text}: ${label}`,
      });
    const work = row.work;
    switch (row.action) {
      case "existing":
        return el("div", { className: "next" }, ...this.#workLine(work, label));
      case "reconsider":
        return el(
          "div",
          { className: "next" },
          el("span", { className: "hold", textContent: "Review scope" }),
          ...this.#workLine(work, label),
        );
      case "verification":
        return el(
          "div",
          { className: "next" },
          el("span", { textContent: "Awaiting GitHub verification" }),
          ...this.#workLine(work, label),
        );
      case "bump":
        return el(
          "div",
          { className: "next" },
          act("Prepare version bump", "bump", allowed(row, "bump")),
        );
      case "migration":
        return el("div", { className: "next" }, act("Plan migration", "plan", row.canPlan));
      case "decision":
        return el(
          "div",
          { className: "next" },
          el("span", { className: "hold", textContent: "Needs a decision" }),
          act("Plan", "plan", row.canPlan),
        );
      case "confirm": {
        const count = row.candidates.length;
        const first = row.candidates[0]?.pr?.number;
        const text =
          count === 1 && first !== undefined
            ? `Review PR #${String(first)}`
            : `Review ${String(count)} possible PRs`;
        return el("div", { className: "next" }, act(text, "link", allowed(row, "link")));
      }
      case "replan":
        return el(
          "div",
          { className: "next" },
          allowed(row, "bump")
            ? act("Prepare another bump", "bump", true)
            : act("Plan again", "plan", row.canPlan),
          row.previous.length === 0
            ? null
            : el("span", { className: "meta", textContent: this.#previousText(row) }),
        );
      case "closed":
        return el(
          "div",
          { className: "next" },
          el("span", {
            className: row.state === "fixed" ? "go" : "",
            textContent:
              row.state === "fixed" && row.fixedAt !== null
                ? `Fixed ${day(row.fixedAt)}`
                : STATE_TEXT[row.state],
          }),
        );
    }
  }

  /** @param {Row} row */
  #previousText(row) {
    const last = row.previous.at(-1);
    if (last === undefined) return "";
    return `Earlier ${last.id ?? (last.pr === null ? "attempt" : `PR #${String(last.pr.number)}`)}${last.status === null ? "" : ` ${last.status}`}`;
  }

  /**
   * The linked work: its local task, its PR and the PR's CI.
   * @param {Work | null} work
   * @param {string} label
   * @returns {Node[]}
   */
  #workLine(work, label) {
    const { el } = this.#host;
    if (work === null) return [];
    /** @type {Node[]} */
    const parts = [];
    const href = work.href;
    if (work.id !== null && work.id === this.#task) {
      parts.push(el("span", { textContent: [work.id, work.stage].filter(Boolean).join(" · ") }));
    } else if (work.id !== null && href !== null && LOCAL_PATH.test(href)) {
      parts.push(
        this.#button(`Open ${work.id}`, `work:${work.id}`, () => this.#host.navigate(href), {
          text: true,
          label: `Open ${work.id}: ${label}`,
        }),
      );
    } else if (work.id !== null) {
      parts.push(el("span", { textContent: work.id }));
    }
    const pr = work.pr;
    if (pr !== null) {
      parts.push(this.#link(pr.url, `PR #${String(pr.number)}`));
      if (pr.state !== "open") {
        parts.push(el("span", { className: "meta", textContent: pr.state }));
      } else {
        const ci = CI_TEXT[pr.ci] ?? `CI ${pr.ci}`;
        parts.push(
          el("span", {
            className: pr.ci === "passing" ? "go" : pr.ci === "failing" ? "hold" : "meta",
            textContent: ci,
          }),
        );
      }
    }
    return parts;
  }

  /** The disclosed facts of a row, its escalation and the confirmation step. */
  #detail(/** @type {Row} */ row) {
    const { el } = this.#host;
    const key = keyOf(row);
    const confirming = this.#confirming.get(key);
    const note = this.#notes.get(key);
    if (confirming) return [this.#confirm(row, confirming, note ?? null)];
    /** @param {string} term @param {...(Node | string | null)} values */
    const kv = (term, ...values) =>
      el("div", {}, el("dt", { textContent: term }), el("dd", {}, ...values));
    /** @param {string} text */
    const mono = (text) => el("span", { className: "mono", textContent: text });
    const facts = el(
      "dl",
      { className: "kv" },
      kv(
        "Advisory",
        this.#link(row.advisoryUrl, row.ghsa, "mono"),
        row.cve === null ? null : mono(row.cve),
      ),
      kv(
        "Status",
        this.#link(row.url, "View on GitHub"),
        el("span", { textContent: `${STATE_TEXT[row.state]}, opened ${day(row.createdAt)}` }),
      ),
      kv("Package", mono(`${row.ecosystem} / ${row.package}`)),
      kv("Project", el("span", { textContent: row.projectName }), mono(row.repo)),
      kv(
        "Manifest",
        row.manifest === "" ? el("span", { textContent: "Unknown" }) : mono(row.manifest),
      ),
      kv(
        "Dependency",
        el("span", { textContent: `${SCOPE_TEXT[row.scope]}, ${RELATION_TEXT[row.relationship]}` }),
      ),
      kv(
        "Installed",
        row.installed === null ? el("span", { textContent: "Unknown" }) : mono(row.installed),
        row.source === null ? null : el("span", { className: "meta" }, "from ", mono(row.source)),
      ),
      kv(
        "Target",
        row.target === null ? el("span", { textContent: "No verified target" }) : mono(row.target),
      ),
      kv("Affected range", mono(row.range)),
      kv(
        "First patched",
        row.patched === null
          ? el("span", { className: "hold", textContent: "No patched version" })
          : mono(row.patched),
      ),
      kv(
        "Recommendation",
        el("strong", { textContent: APPROACH_TEXT[row.approach] }),
        row.reason === "" ? null : el("p", { textContent: row.reason }),
      ),
      row.covers.length > 1
        ? kv("Covers", el("span", { textContent: row.covers.join(", ") }))
        : null,
      row.work === null ? null : kv("Work", ...this.#workFacts(row.work)),
      row.candidates.length === 0
        ? null
        : kv(
            "Possible PRs",
            el(
              "ul",
              { className: "list" },
              ...row.candidates.map((candidate) =>
                el(
                  "li",
                  {},
                  candidate.pr === null
                    ? el("span", { textContent: candidate.id ?? "Unknown" })
                    : this.#link(candidate.pr.url, `PR #${String(candidate.pr.number)}`),
                  el("span", { className: "meta", textContent: " not verified" }),
                ),
              ),
            ),
          ),
      row.previous.length === 0
        ? null
        : kv(
            row.action === "reconsider" ? "Other work" : "Earlier",
            el(
              "ul",
              { className: "list" },
              ...row.previous.map((work) => el("li", {}, ...this.#workFacts(work))),
            ),
          ),
    );
    /** @type {Node[]} */
    const parts = [facts];
    const planIsMain =
      row.action === "migration" ||
      row.action === "decision" ||
      (row.action === "replan" && !allowed(row, "bump"));
    if (row.canPlan && !planIsMain && row.state === "open") {
      parts.push(
        el(
          "div",
          { className: "actions" },
          this.#button(
            "Plan a migration instead",
            `escalate:${key}`,
            () => this.#open(key, "plan"),
            {
              text: true,
              label: `Plan a migration instead: ${row.package} in ${row.projectName}, ${row.cve ?? row.ghsa}, ${row.manifest}`,
            },
          ),
        ),
      );
    }
    if (note) parts.push(this.#note(note));
    return parts;
  }

  /** @param {Work} work @returns {Node[]} */
  #workFacts(work) {
    const { el } = this.#host;
    /** @type {Node[]} */
    const parts = this.#workLine(work, work.id ?? "");
    const state = [work.process, work.stage, work.status]
      .filter((part) => part !== null)
      .join(", ");
    if (state !== "") parts.push(el("span", { className: "meta", textContent: state }));
    if (work.gate !== null) {
      parts.push(
        el("span", {
          className: work.gate === "passing" ? "go" : work.gate === "failing" ? "hold" : "meta",
          textContent: GATE_TEXT[work.gate] ?? work.gate,
        }),
      );
    }
    if (work.review !== null) parts.push(el("span", { textContent: `Review ${work.review}` }));
    return parts;
  }

  /** @param {Note} note */
  #note(note) {
    return this.#host.el("p", {
      className: note.error ? "error" : "note",
      role: note.error ? "alert" : "status",
      textContent: note.text,
    });
  }

  /**
   * The review step before any work: what is affected, what will change, what happens next.
   * @param {Row} row
   * @param {Confirming} confirming
   * @param {Note | null} note
   */
  #confirm(row, confirming, note) {
    const { el } = this.#host;
    const key = keyOf(row);
    const { approach } = confirming;
    const id = this.#id("confirm");
    const busy = this.#preparing.has(key);
    const can = allowed(row, approach);
    const subject = `${row.package} in ${row.projectName}`;
    const title = {
      bump: `Prepare a version bump of ${subject}`,
      plan: `Plan the upgrade of ${subject}`,
      link: `Confirm a pull request for ${subject}`,
    }[approach];
    const process = {
      bump: "A Fix task (core/fix)",
      plan: "A Refine task (core/refine); its approved spec creates the linked Build task",
      link: "No new task: the confirmed PR is linked",
    }[approach];
    const explain = {
      bump: "No agent starts now. Use Start agent on the Fix task. The worker changes only the files listed, then the normal gate and review apply.",
      plan: "No agent starts now. The task asks for a migration plan, compatibility tests and rollback criteria. When you approve its spec, fctry creates the linked Build task, and the scheduler may dispatch a ready Build if it is configured to.",
      link: "Only link a PR that changes this package in this manifest to a version outside the affected range. It keeps its own validation and merge controls; no branch is created.",
    }[approach];
    /** @param {string} term @param {...(Node | string | null)} values */
    const kv = (term, ...values) =>
      el("div", {}, el("dt", { textContent: term }), el("dd", {}, ...values));
    /** @param {string} text */
    const mono = (text) => el("span", { className: "mono", textContent: text });
    const changed = row.token !== confirming.token;
    const cancel = () => {
      this.#confirming.delete(key);
      this.#notes.delete(key);
      this.#focusNext = [`act:${key}`, `toggle:${key}`];
      this.#renderList();
    };
    /** @type {Node[]} */
    const actions = [];
    if (approach === "link") {
      actions.push(
        el(
          "ul",
          { className: "candidates", "aria-label": "Possible pull requests" },
          ...row.candidates.map((candidate) => {
            const pr = candidate.pr;
            if (pr === null) return el("li", { textContent: candidate.id ?? "Unknown" });
            return el(
              "li",
              {},
              el(
                "span",
                {},
                this.#link(pr.url, `PR #${String(pr.number)}`),
                el("span", { className: "meta", textContent: ` ${CI_TEXT[pr.ci] ?? pr.ci}` }),
              ),
              this.#button(
                busy ? "Linking" : `Link PR #${String(pr.number)}`,
                `do:${key}:${String(pr.number)}`,
                () => void this.#prepare(key, "link", pr.number),
                { disabled: busy || !can },
              ),
            );
          }),
        ),
      );
    }
    const row2 = el(
      "div",
      { className: "actions" },
      approach === "link"
        ? null
        : this.#button(
            busy
              ? "Preparing"
              : approach === "bump"
                ? "Prepare version bump"
                : "Create planning task",
            `do:${key}`,
            () => void this.#prepare(key, approach, null),
            { disabled: busy || !can },
          ),
      approach === "link" && row.canPlan
        ? this.#button(
            "None of these: plan instead",
            `none:${key}`,
            () => this.#open(key, "plan"),
            {
              text: true,
            },
          )
        : null,
      this.#button("Cancel", `cancel:${key}`, cancel, { text: true }),
    );
    return el(
      "section",
      {
        className: "confirm",
        "aria-labelledby": id,
        onkeydown: (/** @type {KeyboardEvent} */ event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            cancel();
          }
        },
      },
      el("h4", { id, tabIndex: -1, "data-focus": `confirm:${key}`, textContent: title }),
      changed
        ? el("p", {
            className: "error",
            role: "alert",
            textContent:
              "This vulnerability changed since you opened this step. Check the revised recommendation before you confirm.",
          })
        : null,
      el(
        "dl",
        { className: "kv" },
        kv("Project", el("span", { textContent: row.projectName }), mono(row.repo)),
        kv(
          "Advisory",
          this.#link(row.advisoryUrl, row.ghsa, "mono"),
          this.#link(row.url, "View on GitHub"),
        ),
        kv("Affected range", mono(row.range)),
        kv(
          "Dependency",
          el("span", {
            textContent: `${SCOPE_TEXT[row.scope]}, ${RELATION_TEXT[row.relationship]}`,
          }),
        ),
        kv(
          "Manifest",
          row.manifest === "" ? el("span", { textContent: "Unknown" }) : mono(row.manifest),
        ),
        approach === "bump"
          ? kv(
              "Change",
              mono(
                `${row.package} ${row.installed ?? "unknown"} → ${row.target ?? "no verified target"}`,
              ),
            )
          : null,
        approach === "bump"
          ? kv(
              "Files",
              row.files.length === 0
                ? el("span", { className: "hold", textContent: "None listed" })
                : el(
                    "ul",
                    { className: "list" },
                    ...row.files.map((file) => el("li", {}, mono(file))),
                  ),
            )
          : null,
        kv(
          "Recommendation",
          el("strong", { textContent: APPROACH_TEXT[row.approach] }),
          row.reason === "" ? null : el("p", { textContent: row.reason }),
        ),
        kv("Vulnerabilities", el("span", { textContent: row.covers.join(", ") })),
        kv("Creates", el("span", { textContent: process })),
      ),
      el("p", { className: "meta", textContent: explain }),
      can
        ? null
        : el("p", {
            className: "error",
            textContent: "This step is no longer available for this dependency.",
          }),
      ...actions,
      row2,
      note === null ? null : this.#note(note),
    );
  }

  /**
   * Opens the confirmation step of a row and moves focus to its heading.
   * @param {string} key
   * @param {Approach} approach
   */
  #open(key, approach) {
    const row = this.#row(key);
    if (row === null || !allowed(row, approach)) return;
    this.#rowsOpen.add(key);
    this.#notes.delete(key);
    this.#confirming.set(key, { approach, token: row.token });
    this.#focusNext = [`confirm:${key}`];
    this.#renderList();
  }

  /**
   * A native button. A disabled one stays focusable (`aria-disabled`), so a refresh that
   * disables it does not drop the focus.
   * @param {string} text
   * @param {string} focus The key that finds this control again after a render.
   * @param {() => void} onclick
   * @param {{ disabled?: boolean, text?: boolean, label?: string }} [options]
   */
  #button(text, focus, onclick, options = {}) {
    const disabled = options.disabled === true;
    return this.#host.el("button", {
      className: "button",
      "data-variant": options.text === true ? "text" : null,
      type: "button",
      textContent: text,
      "aria-label": options.label ?? null,
      "aria-disabled": disabled ? "true" : null,
      "data-focus": focus,
      onclick: () => {
        if (!disabled) onclick();
      },
    });
  }

  /**
   * A link to github.com in a new tab; any other address stays text.
   * @param {string} url
   * @param {string} text
   * @param {string} [className]
   */
  #link(url, text, className = "") {
    const { el } = this.#host;
    return GITHUB_URL.test(url)
      ? el("a", {
          href: url,
          target: "_blank",
          rel: "noreferrer noopener",
          className,
          textContent: text,
        })
      : el("span", { className, textContent: text });
  }

  /** @param {string} prefix */
  #id(prefix) {
    this.#ids += 1;
    return `${prefix}-${String(this.#ids)}`;
  }

  /**
   * Replaces the children of `container`; the control that had focus, or the one asked for, has
   * it again afterwards.
   * @param {HTMLElement} container
   * @param {Node[]} children
   */
  #swap(container, children) {
    const root = this.shadowRoot;
    if (root === null) return;
    const active = root.activeElement;
    const had =
      active instanceof HTMLElement && container.contains(active)
        ? (active.dataset.focus ?? null)
        : null;
    container.replaceChildren(...children);
    const wanted = had === null ? this.#focusNext : [...this.#focusNext, had];
    if (wanted.length === 0) return;
    /** @type {Map<string, HTMLElement>} */
    const found = new Map();
    for (const node of container.querySelectorAll("[data-focus]")) {
      if (node instanceof HTMLElement && node.dataset.focus !== undefined)
        found.set(node.dataset.focus, node);
    }
    for (const key of wanted) {
      const node = found.get(key);
      if (node === undefined) continue;
      if (node !== root.activeElement) node.focus({ preventScroll: key === had });
      return;
    }
  }
}

class VulnerabilitiesView extends Security {
  constructor() {
    super("view");
  }
}

class TaskTab extends Security {
  constructor() {
    super("tab");
  }
}

if (customElements.get(VIEW_TAG) === undefined)
  customElements.define(VIEW_TAG, VulnerabilitiesView);
if (customElements.get(TAB_TAG) === undefined) customElements.define(TAB_TAG, TaskTab);
