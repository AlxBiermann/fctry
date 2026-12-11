// @ts-check
// A browser ES module: the view `fctry-sessions-overview` of the Sessions plugin. fctry sets
// `project` (the project chosen in the sidebar, or null) and `fctry` on the element, again on
// every change. Everything it shows comes from the `sessions.*` commands.
/** @import { PluginUiHost, Project } from "@fctry/plugin-sdk" */
const TAG = "fctry-sessions-overview";
const PERIODS = [7, 30, 90];
const PAGE = 50;
const NAMES = /** @type {Record<string, string>} */ ({
  claude: "Claude Code",
  codex: "Codex",
  omp: "omp",
  opencode: "OpenCode",
  cursor: "Cursor",
  gemini: "Gemini CLI",
});

/**
 * @typedef {{ sessions: number, ms: number, tokens: number, cacheTokens: number, cost: number | null, costSessions: number }} Totals
 * @typedef {{ factory: Totals, direct: Totals, share: number | null }} Split
 * @typedef {{
 *   total: Split,
 *   outside: number,
 *   harnesses: (Split & { harness: string, models: (Split & { model: string })[] })[],
 *   outcomes: { harness: string, tasks: number, merged: number, done: number, neededHuman: number, reviewRounds: number | null }[],
 *   daily: { date: string, factory: number, direct: number, share: number | null }[],
 *   lastScanAt: string | null,
 * }} Stats
 * @typedef {{ harness: string, id: string, startedAt: string, durationMs: number, model: string | null, projectName: string, cwd: string | null, branch: string | null }} Listed
 * @typedef {{ total: number, sessions: Listed[] }} List
 * @typedef {{
 *   harnesses: { harness: string, name: string, enabled: boolean, dirs: string[] }[],
 *   notRead: { harness: string, name: string }[],
 *   keepDays: number,
 *   lastScan: { at: string, durationMs: number, complete: boolean, harnesses: { harness: string, sessions: number, error: string | null }[], factoryError: string | null } | null,
 * }} Status
 */

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
*, *::before, *::after { box-sizing: border-box; }
:host { display: grid; gap: 2.5rem; min-width: 0; }
h2, p { margin: 0; }
h2 { font-size: var(--fs-object); font-weight: 700; line-height: 1.25; }
section { display: grid; gap: 1rem; min-width: 0; }
.head { display: flex; flex-wrap: wrap; align-items: end; justify-content: space-between; gap: 1rem 2rem; }
.filters { display: flex; flex-wrap: wrap; align-items: end; gap: 1rem 1.5rem; }
.filters .field { width: 13rem; max-width: 100%; }
.reads { max-width: 46rem; }
.headline { display: grid; gap: 0.35rem; }
.share { font-size: var(--fs-object); font-weight: 700; line-height: 1.25; }
.scroll { min-width: 0; overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: var(--fs-card); }
.narrow { max-width: 52rem; }
th {
  padding: 0 1rem 0.5rem 0;
  border-bottom: 2px solid var(--text);
  font-size: var(--fs-meta);
  font-weight: 700;
  text-align: left;
  white-space: nowrap;
}
td { padding: 0.6rem 1rem 0.6rem 0; border-bottom: 1px solid var(--line); vertical-align: baseline; white-space: nowrap; }
th:last-child, td:last-child { padding-right: 0; }
[data-align="end"] { font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
tr.model td { color: var(--text-quiet); }
tr.model td:first-child { padding-left: 1.5rem; }
.toggle {
  display: inline-flex;
  align-items: baseline;
  gap: 0.5rem;
  min-height: 1.5rem;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text);
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
.toggle::before {
  width: 0;
  height: 0;
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  border-left: 5px solid currentColor;
  content: "";
  translate: 0 -0.1em;
}
.toggle[aria-expanded="true"]::before {
  border-top: 5px solid currentColor;
  border-right: 4px solid transparent;
  border-bottom: 0;
  border-left: 4px solid transparent;
}
.bar { display: inline-block; width: 60px; height: 0.5rem; margin-left: 0.75rem; background: var(--surface-2); vertical-align: middle; }
.fill { display: block; height: 100%; background: var(--text); }
.days { display: flex; align-items: end; gap: 2px; height: 4rem; max-width: 52rem; border-bottom: 1px solid var(--line); }
.day { flex: 1 1 0; min-width: 2px; height: 100%; display: flex; align-items: end; background: var(--surface); }
.day > span { display: block; width: 100%; background: var(--text); }
.day[data-empty] { background: transparent; }
.axis { display: flex; justify-content: space-between; max-width: 52rem; }
td.place { min-width: 14rem; max-width: 24rem; white-space: normal; overflow-wrap: anywhere; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 1rem 1.5rem; }
.empty { display: grid; gap: 1rem; max-width: 46rem; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@media (max-width: 899.98px) {
  .filters, .filters .field { width: 100%; }
  .head > .button { width: 100%; }
}
`);

/** @param {number} value */
const percent = (value) => `${String(Math.round(value * 100))}%`;

/** A duration in hours and minutes, or seconds below a minute. */
function duration(/** @type {number} */ ms) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return `${String(Math.round(ms / 1000))} s`;
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest)} min`;
}

/** A token count in k or M. */
function tokens(/** @type {number} */ count) {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)} M`;
  if (count >= 1000) return `${String(Math.round(count / 1000))} k`;
  return String(count);
}

/** Cost in US dollars as the harnesses report it; a dash when none of the sessions reports one. */
const cost = (/** @type {Totals} */ totals) =>
  totals.cost === null ? "–" : `$${totals.cost.toFixed(totals.cost < 10 ? 2 : 0)}`;

const when = (/** @type {string} */ at) =>
  new Date(at).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/** A `YYYY-MM-DD` day of the daily series as a short date. */
const day = (/** @type {string} */ date) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short" });

const plural = (
  /** @type {number} */ count,
  /** @type {string} */ one,
  /** @type {string} */ many,
) => `${String(count)} ${count === 1 ? one : many}`;

class Overview extends HTMLElement {
  /** @type {PluginUiHost | null} */
  #fctry = null;
  /** @type {Project | null} */
  #sidebar = null;
  /** The project filter: an id, or "" for all projects. */
  #projectId = "";
  #days = 30;
  /** @type {Project[]} */
  #projects = [];
  /** @type {Status | null} */
  #status = null;
  /** @type {Stats | null} */
  #stats = null;
  /** @type {Listed[]} */
  #direct = [];
  #directTotal = 0;
  /** @type {Set<string>} */
  #open = new Set();
  /** @type {string | null} */
  #error = null;
  #scanning = false;
  #loadSeq = 0;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  /** @param {PluginUiHost} value */
  set fctry(value) {
    const first = this.#fctry === null;
    this.#fctry = value;
    if (this.shadowRoot !== null) this.shadowRoot.adoptedStyleSheets = [value.styles, sheet];
    if (first) void this.#load();
  }

  /** @param {Project | null} value */
  set project(value) {
    const id = value?.id ?? "";
    if ((this.#sidebar?.id ?? "") === id) return;
    this.#sidebar = value;
    this.#projectId = id;
    if (this.#fctry !== null) void this.#load();
  }

  async #load() {
    const fctry = this.#fctry;
    if (fctry === null) return;
    const seq = (this.#loadSeq += 1);
    const scope = this.#projectId === "" ? {} : { project: this.#projectId };
    try {
      const [projects, status, stats, direct] = await Promise.all([
        fctry.rpc("project.list", {}),
        fctry.rpc("sessions.status", {}),
        fctry.rpc("sessions.stats", { days: this.#days, ...scope }),
        fctry.rpc("sessions.list", { days: this.#days, factory: false, limit: PAGE, ...scope }),
      ]);
      if (seq !== this.#loadSeq) return;
      this.#projects = /** @type {Project[]} */ (projects);
      this.#status = /** @type {Status} */ (status);
      this.#stats = /** @type {Stats} */ (stats);
      this.#direct = /** @type {List} */ (direct).sessions;
      this.#directTotal = /** @type {List} */ (direct).total;
      this.#error = null;
    } catch (error) {
      if (seq !== this.#loadSeq) return;
      this.#error = fctry.errorText(error);
    }
    this.#render();
  }

  async #more() {
    const fctry = this.#fctry;
    if (fctry === null) return;
    const scope = this.#projectId === "" ? {} : { project: this.#projectId };
    try {
      const page = /** @type {List} */ (
        await fctry.rpc("sessions.list", {
          days: this.#days,
          factory: false,
          limit: PAGE,
          offset: this.#direct.length,
          ...scope,
        })
      );
      this.#direct = [...this.#direct, ...page.sessions];
      this.#directTotal = page.total;
      this.#error = null;
    } catch (error) {
      this.#error = fctry.errorText(error);
    }
    this.#render();
  }

  async #scan() {
    const fctry = this.#fctry;
    if (fctry === null || this.#scanning) return;
    this.#scanning = true;
    this.#render();
    try {
      await fctry.rpc("sessions.scan", {});
      this.#scanning = false;
      await this.#load();
    } catch (error) {
      this.#scanning = false;
      this.#error = fctry.errorText(error);
      this.#render();
    }
  }

  #render() {
    const fctry = this.#fctry;
    const root = this.shadowRoot;
    if (fctry === null || root === null) return;
    const { el } = fctry;
    const status = this.#status;
    const stats = this.#stats;
    /** @type {(Node | null)[]} */
    const parts = [this.#head(), this.#reads()];
    if (this.#error !== null) {
      parts.push(el("p", { className: "error", role: "alert", textContent: this.#error }));
    }
    const scanError = status?.lastScan?.harnesses.find((row) => row.error !== null);
    if (scanError !== undefined) {
      parts.push(
        el("p", {
          className: "error",
          role: "alert",
          textContent: `The last scan could not read ${NAMES[scanError.harness] ?? scanError.harness}: ${String(scanError.error)}`,
        }),
      );
    }
    if (status !== null && stats !== null) {
      const indexed = status.lastScan?.harnesses.reduce((sum, row) => sum + row.sessions, 0) ?? 0;
      if (indexed === 0) parts.push(this.#empty(status));
      else if (stats.total.share === null) parts.push(this.#headline(stats));
      else {
        parts.push(
          this.#headline(stats),
          this.#harnessTable(stats),
          this.#outcomeTable(stats),
          this.#daily(stats),
          this.#directList(),
        );
      }
    }
    root.replaceChildren(...parts.filter((part) => part !== null));
  }

  #head() {
    const { el } = /** @type {PluginUiHost} */ (this.#fctry);
    const period = el(
      "select",
      {
        className: "control",
        id: "period",
        onchange: (/** @type {Event} */ event) => {
          this.#days = Number(/** @type {HTMLSelectElement} */ (event.currentTarget).value);
          void this.#load();
        },
      },
      ...PERIODS.map((days) =>
        el(
          "option",
          { value: String(days), selected: days === this.#days },
          `Last ${String(days)} days`,
        ),
      ),
    );
    const project = el(
      "select",
      {
        className: "control",
        id: "project",
        onchange: (/** @type {Event} */ event) => {
          this.#projectId = /** @type {HTMLSelectElement} */ (event.currentTarget).value;
          void this.#load();
        },
      },
      el("option", { value: "", selected: this.#projectId === "" }, "All projects"),
      ...this.#projects.map((item) =>
        el("option", { value: item.id, selected: item.id === this.#projectId }, item.name),
      ),
    );
    return el(
      "div",
      { className: "head" },
      el(
        "div",
        { className: "filters" },
        el(
          "div",
          { className: "field" },
          el("label", { className: "label", htmlFor: "period" }, "Period"),
          el("span", { className: "select" }, period),
        ),
        el(
          "div",
          { className: "field" },
          el("label", { className: "label", htmlFor: "project" }, "Project"),
          el("span", { className: "select" }, project),
        ),
      ),
      el(
        "button",
        {
          className: "button",
          type: "button",
          disabled: this.#scanning,
          onclick: () => void this.#scan(),
        },
        this.#scanning ? "Scanning" : "Scan now",
      ),
    );
  }

  /** What is read, from where, and when last. */
  #reads() {
    const { el } = /** @type {PluginUiHost} */ (this.#fctry);
    const status = this.#status;
    const read = status?.harnesses.filter((row) => row.enabled).map((row) => row.name) ?? [];
    const notRead = status?.notRead.map((row) => row.name) ?? [];
    const scan = status?.lastScan;
    return el(
      "div",
      { className: "reads" },
      el(
        "p",
        { className: "meta" },
        "Reads the metadata of local harness logs: when, where, which model, tokens and cost. No prompt or response text is kept, and nothing leaves this machine.",
      ),
      el(
        "p",
        { className: "meta" },
        read.length === 0 ? "No harness is read." : `Reads ${read.join(", ")}.`,
        notRead.length === 0 ? "" : ` Not read yet: ${notRead.join(", ")}.`,
        scan == null
          ? " No scan yet."
          : ` Last scan ${when(scan.at)}, ${duration(scan.durationMs)}${scan.complete ? "" : ", some logs are left for the next scan"}.`,
      ),
    );
  }

  /** @param {Status} status */
  #empty(status) {
    const fctry = /** @type {PluginUiHost} */ (this.#fctry);
    const { el } = fctry;
    const enabled = status.harnesses.filter((row) => row.enabled);
    const text =
      enabled.length === 0
        ? "No harness is turned on. Turn on the harnesses you use in the Sessions settings, then scan."
        : status.lastScan === null
          ? "No scan yet. Scan now to read the logs of the harnesses on this machine."
          : `No sessions found in the logs of ${enabled.map((row) => row.name).join(", ")} from the last ${plural(status.keepDays, "day", "days")}. Turn on the harnesses you use, or add the directories their logs are in, in the Sessions settings.`;
    return el(
      "section",
      { className: "empty" },
      el("p", {}, text),
      el(
        "div",
        { className: "actions" },
        el(
          "button",
          {
            className: "button",
            type: "button",
            "data-variant": "text",
            onclick: () => fctry.navigate("/settings/plugins/sessions"),
          },
          "Open Sessions settings",
        ),
      ),
    );
  }

  /** @param {Stats} stats */
  #headline(stats) {
    const { el } = /** @type {PluginUiHost} */ (this.#fctry);
    const { factory, direct, share } = stats.total;
    const outside =
      stats.outside === 0
        ? ""
        : ` ${plural(stats.outside, "session", "sessions")} outside registered projects ${stats.outside === 1 ? "is" : "are"} not counted.`;
    return el(
      "section",
      { className: "headline", "aria-label": "Share through the factory" },
      el(
        "p",
        { className: "share" },
        share === null
          ? "No session in a registered project in this period."
          : `${percent(share)} of sessions ran through the factory`,
      ),
      el(
        "p",
        { className: "meta" },
        share === null
          ? `Only sessions whose directory is a registered project, below it or a task worktree of it count.${outside}`
          : `${plural(factory.sessions, "factory session", "factory sessions")} with a task, gate and review; ${plural(direct.sessions, "direct session", "direct sessions")} without.${outside}`,
      ),
    );
  }

  /** @param {number | null} value @param {string} label */
  #bar(value, label) {
    const { el } = /** @type {PluginUiHost} */ (this.#fctry);
    if (value === null) return el("span", {}, "–");
    return el(
      "span",
      {},
      percent(value),
      el(
        "span",
        { className: "bar", role: "img", "aria-label": label },
        el("span", { className: "fill", style: `width: ${String(Math.round(value * 100))}%` }),
      ),
    );
  }

  /** @param {Stats} stats */
  #harnessTable(stats) {
    const { el } = /** @type {PluginUiHost} */ (this.#fctry);
    /** @param {Split} row */
    const cells = (row) => {
      const all = {
        ms: row.factory.ms + row.direct.ms,
        tokens: row.factory.tokens + row.direct.tokens,
      };
      const costs = /** @type {Totals} */ ({
        ...row.factory,
        cost:
          row.factory.cost === null && row.direct.cost === null
            ? null
            : (row.factory.cost ?? 0) + (row.direct.cost ?? 0),
      });
      return [
        el("td", { "data-align": "end" }, String(row.factory.sessions)),
        el("td", { "data-align": "end" }, String(row.direct.sessions)),
        el(
          "td",
          { "data-align": "end" },
          this.#bar(
            row.share,
            `${row.share === null ? "No" : percent(row.share)} through the factory`,
          ),
        ),
        el("td", { "data-align": "end" }, duration(all.ms)),
        el("td", { "data-align": "end" }, tokens(all.tokens)),
        el("td", { "data-align": "end" }, cost(costs)),
      ];
    };
    /** @type {HTMLTableRowElement[]} */
    const rows = [];
    for (const row of stats.harnesses) {
      const open = this.#open.has(row.harness);
      rows.push(
        el(
          "tr",
          {},
          el(
            "td",
            {},
            el(
              "button",
              {
                className: "toggle",
                type: "button",
                "aria-expanded": String(open),
                "aria-label": `${NAMES[row.harness] ?? row.harness}, ${open ? "hide" : "show"} models`,
                onclick: () => {
                  if (open) this.#open.delete(row.harness);
                  else this.#open.add(row.harness);
                  this.#render();
                },
              },
              NAMES[row.harness] ?? row.harness,
            ),
          ),
          ...cells(row),
        ),
      );
      if (!open) continue;
      for (const model of row.models) {
        rows.push(
          el(
            "tr",
            { className: "model" },
            el("td", { className: "mono" }, model.model),
            ...cells(model),
          ),
        );
      }
    }
    return el(
      "section",
      {},
      el("h2", {}, "By harness"),
      el(
        "p",
        { className: "meta" },
        "Time is wall time from the first to the last record of a session. Tokens are input and output without cache reads and writes. Cost is as the harness reports it; a dash means it reports none. A session counts once for each model it used.",
      ),
      el(
        "div",
        { className: "scroll" },
        el(
          "table",
          {},
          el(
            "caption",
            { className: "visually-hidden" },
            "Factory and direct sessions per harness",
          ),
          el(
            "thead",
            {},
            el(
              "tr",
              {},
              el("th", { scope: "col" }, "Harness"),
              el("th", { scope: "col", "data-align": "end" }, "Factory"),
              el("th", { scope: "col", "data-align": "end" }, "Direct"),
              el("th", { scope: "col", "data-align": "end" }, "Through the factory"),
              el("th", { scope: "col", "data-align": "end" }, "Time"),
              el("th", { scope: "col", "data-align": "end" }, "Tokens"),
              el("th", { scope: "col", "data-align": "end" }, "Cost"),
            ),
          ),
          el("tbody", {}, ...rows),
        ),
      ),
    );
  }

  /** @param {Stats} stats */
  #outcomeTable(stats) {
    const { el } = /** @type {PluginUiHost} */ (this.#fctry);
    const body =
      stats.outcomes.length === 0
        ? el("p", { className: "meta" }, "No factory session in this period is linked to a task.")
        : el(
            "div",
            { className: "scroll narrow" },
            el(
              "table",
              {},
              el(
                "caption",
                { className: "visually-hidden" },
                "Outcome of factory tasks per harness",
              ),
              el(
                "thead",
                {},
                el(
                  "tr",
                  {},
                  el("th", { scope: "col" }, "Harness"),
                  el("th", { scope: "col", "data-align": "end" }, "Tasks"),
                  el("th", { scope: "col", "data-align": "end" }, "Merged"),
                  el("th", { scope: "col", "data-align": "end" }, "Needed a human"),
                  el("th", { scope: "col", "data-align": "end" }, "Review rounds"),
                ),
              ),
              el(
                "tbody",
                {},
                ...stats.outcomes.map((row) =>
                  el(
                    "tr",
                    {},
                    el("td", {}, NAMES[row.harness] ?? row.harness),
                    el("td", { "data-align": "end" }, String(row.tasks)),
                    el("td", { "data-align": "end" }, String(row.merged)),
                    el("td", { "data-align": "end" }, String(row.neededHuman)),
                    el(
                      "td",
                      { "data-align": "end" },
                      row.reviewRounds === null ? "–" : row.reviewRounds.toFixed(1),
                    ),
                  ),
                ),
              ),
            ),
          );
    return el(
      "section",
      {},
      el("h2", {}, "Inside the factory"),
      el(
        "p",
        { className: "meta" },
        "The tasks the factory sessions of each harness worked on: how many merged, how many stopped and needed you, and the reviews per reviewed task.",
      ),
      body,
    );
  }

  /** @param {Stats} stats */
  #daily(stats) {
    const { el } = /** @type {PluginUiHost} */ (this.#fctry);
    const first = stats.daily[0]?.date;
    const last = stats.daily.at(-1)?.date;
    return el(
      "section",
      {},
      el("h2", {}, "Share per day"),
      el(
        "div",
        {
          className: "days",
          role: "list",
          "aria-label": "Share of sessions through the factory per day",
        },
        ...stats.daily.map((day) =>
          el(
            "div",
            {
              className: "day",
              role: "listitem",
              "data-empty": day.share === null ? "" : null,
              title: `${day.date}: ${day.share === null ? "no session" : `${percent(day.share)} of ${String(day.factory + day.direct)}`}`,
              "aria-label": `${day.date}: ${day.share === null ? "no session" : `${percent(day.share)} through the factory, ${String(day.factory)} factory, ${String(day.direct)} direct`}`,
            },
            day.share === null
              ? null
              : el("span", {
                  style: `height: ${String(Math.max(2, Math.round(day.share * 100)))}%`,
                }),
          ),
        ),
      ),
      el(
        "div",
        { className: "axis meta" },
        el("span", {}, first === undefined ? "" : day(first)),
        el("span", {}, last === undefined ? "" : day(last)),
      ),
    );
  }

  #directList() {
    const { el } = /** @type {PluginUiHost} */ (this.#fctry);
    const rows = this.#direct.map((session) =>
      el(
        "tr",
        {},
        el("td", {}, when(session.startedAt)),
        el("td", {}, NAMES[session.harness] ?? session.harness),
        el("td", { className: "mono" }, session.model ?? "–"),
        el("td", { "data-align": "end" }, duration(session.durationMs)),
        el("td", {}, session.projectName),
        el(
          "td",
          { className: "mono place" },
          session.branch ?? session.cwd ?? "–",
          session.branch !== null && session.cwd !== null
            ? el("span", { className: "meta", style: "display: block" }, session.cwd)
            : null,
        ),
      ),
    );
    return el(
      "section",
      {},
      el("h2", {}, "Direct sessions"),
      el(
        "p",
        { className: "meta" },
        this.#directTotal === 0
          ? "No session bypassed the factory in this period."
          : `${plural(this.#directTotal, "session", "sessions")} in your projects ran without a fctry task, gate or review. Newest first.`,
      ),
      rows.length === 0
        ? null
        : el(
            "div",
            { className: "scroll" },
            el(
              "table",
              {},
              el("caption", { className: "visually-hidden" }, "Direct sessions"),
              el(
                "thead",
                {},
                el(
                  "tr",
                  {},
                  el("th", { scope: "col" }, "When"),
                  el("th", { scope: "col" }, "Harness"),
                  el("th", { scope: "col" }, "Model"),
                  el("th", { scope: "col", "data-align": "end" }, "Duration"),
                  el("th", { scope: "col" }, "Project"),
                  el("th", { scope: "col" }, "Branch or directory"),
                ),
              ),
              el("tbody", {}, ...rows),
            ),
          ),
      this.#direct.length < this.#directTotal
        ? el(
            "div",
            { className: "actions" },
            el(
              "button",
              {
                className: "button",
                type: "button",
                "data-variant": "text",
                onclick: () => void this.#more(),
              },
              "Show more",
            ),
          )
        : null,
    );
  }
}

if (customElements.get(TAG) === undefined) customElements.define(TAG, Overview);
