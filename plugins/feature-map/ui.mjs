// @ts-check
// Both surfaces read one checkout at a time. Only an opened feature needs the Markdown and
// individual matches. The runner is a command to read, never an action of this element.
/** @import { PluginUiHost, Project, TaskDetail } from "@fctry/plugin-sdk" */
const VIEW = "fctry-feature-map-overview";
const TAB = "fctry-feature-map-task";

/**
 * @typedef {{project: string} | {task: string}} Scope
 * @typedef {object} Feature
 * @property {string} key
 * @property {string} title
 * @property {string} path
 * @property {"verified" | "draft" | "stale" | "invalid"} status
 * @property {string | null} lastVerified
 * @property {string[]} covers
 * @property {number} fileCount
 * @property {boolean} affected
 * @property {string[]} changed
 * @property {string[]} problems
 * @typedef {Feature & {markdown: string, files: string[], command: string}} Detail
 * @typedef {object} Listing
 * @property {string} project
 * @property {{createdCommit: string, lastCommit: string} | null} checkpoint
 * @property {"off" | "auto" | "required"} mode
 * @property {Feature[]} features
 * @property {string[]} problems
 * @property {{total: number, covered: number}} coverage
 * @property {string[]} uncovered
 */

const STATUS = {
  verified: { label: "Verified", lamp: "ok" },
  draft: { label: "Draft", lamp: "wait" },
  stale: { label: "Stale", lamp: "skip" },
  invalid: { label: "Invalid", lamp: "fail" },
};

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
*, *::before, *::after { box-sizing: border-box; }
:host {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1.25rem;
  min-width: 0;
  container-type: inline-size;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
[hidden] { display: none !important; }
p, h2, h3 { margin: 0; }
h2 { font-size: var(--fs-object); line-height: 1.25; }
h3 { font-size: var(--fs-card); }
.top, .filters, .coverage {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1.25rem;
  align-items: center;
}
.top > :first-child { min-width: 0; margin-right: auto; }
.top .select { flex: 1 1 12rem; max-width: 24rem; }
.top .button { min-height: var(--target); }
.top .button:disabled { background: none; }
.stack, .notices, .detail {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1.25rem;
}
.notices:empty, .message:empty { display: none; }
.coverage { font-size: var(--fs-card); gap: 0.5rem 1rem; }
.mapping { display: grid; gap: 0.5rem; min-width: 0; }
.mapping code { user-select: all; }
.track { flex: 1 1 6rem; height: 0.5rem; background: var(--surface-2); }
.track > span { display: block; height: 100%; background: var(--text); }
.gaps { display: grid; min-width: 0; gap: 0.5rem; padding: 1rem; background: var(--surface); }
.filters .control[type="search"] { flex: 1 1 15rem; min-width: 0; }
.filters .select { flex: 0 1 11rem; min-width: 0; }
.filters .meta { margin-left: auto; }
.ledger { margin: 0; padding: 0; list-style: none; }
.columns, .entry {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 6.25rem 7rem minmax(0, 31%);
  align-items: baseline;
  gap: 0.35rem 1rem;
  padding-inline: 1.5rem 0.5rem;
}
.columns { padding-bottom: 0.55rem; border-bottom: 2px solid var(--text); }
.ledger > li { border-bottom: 1px solid var(--line); }
.entry {
  position: relative;
  width: 100%;
  min-height: var(--target);
  padding-block: 0.85rem;
  border: 0;
  background: none;
  color: inherit;
  text-align: left;
  font: inherit;
  font-size: var(--fs-card);
  line-height: 1.4;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.entry::before {
  content: "";
  position: absolute;
  top: 1.2rem;
  left: 0.5rem;
  border: 0.3rem solid transparent;
  border-right: 0;
  border-left: 0.45rem solid currentColor;
}
.entry[aria-expanded="true"]::before { rotate: 90deg; }
.entry:hover, .entry[aria-expanded="true"] { background: var(--surface); }
.entry .mono { display: block; color: var(--text-quiet); margin-top: 0.2rem; }
.state { display: flex; align-items: center; gap: 0.5rem; }
.state[data-status="verified"] { color: var(--go-text); }
.state[data-status="invalid"] { color: var(--hold-text); font-weight: 700; }
.last { white-space: nowrap; }
.last > span { position: absolute; clip-path: inset(50%); }
.changed, .issues { grid-column: 1 / -1; }
.changed .mono { display: inline; }
.issues { color: var(--hold-text); white-space: pre-line; font-size: var(--fs-meta); }
.detail {
  padding: 1.25rem 1rem 1.75rem 1.5rem;
  border-left: 2px solid var(--text);
  min-width: 0;
}
.detail .kv > div { grid-template-columns: 7rem minmax(0, 1fr); }
.detail .kv dd, .paths { white-space: pre-wrap; }
.paths { max-height: 16rem; overflow: auto; margin: 0; line-height: 1.65; }
summary { min-height: var(--target); padding-block: 0.65rem; cursor: pointer; font-size: var(--fs-card); }
.runner { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.5rem; }
.runner .panel { white-space: pre-wrap; user-select: all; }
.md table { display: block; overflow-x: auto; }
@container (max-width: 45rem) {
  .columns { display: none; }
  .ledger { border-top: 2px solid var(--text); }
  .entry { grid-template-columns: minmax(0, 1fr) auto; gap: 0.5rem 0.75rem; }
  .last, .matches { grid-column: 1 / -1; font-size: var(--fs-meta); }
  .last > span { position: static; clip-path: none; color: var(--text-quiet); }
  .matches .mono { display: inline; margin-left: 0.75rem; }
  .detail { padding-inline: 1rem 0; }
}
@container (max-width: 30rem) {
  .top, .filters { gap: 0.5rem 1rem; }
  .top > .meta { order: 1; flex-basis: 100%; }
  .filters .control[type="search"] { flex-basis: 100%; }
  .entry, .detail .kv > div { grid-template-columns: minmax(0, 1fr); }
  .detail .kv > div { gap: 0.1rem; }
  .matches .mono { display: block; margin-left: 0; }
}
`);

/** @param {number} n @param {string} noun */
const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/**
 * The loading line belongs to just this opening of this row. Closing the row, refreshing
 * the list or switching projects detaches it, even when the new checkout has the same key.
 * @param {PluginUiHost} host
 * @param {Scope} scope
 * @param {string} key
 * @param {HTMLElement} pending
 */
async function readFeature(host, scope, key, pending) {
  const { el } = host;
  try {
    const feature = /** @type {Detail} */ (await host.rpc("feature-map.get", { ...scope, key }));
    if (!pending.isConnected) return;
    const body = await host.markdown(feature.markdown);
    if (!pending.isConnected) return;
    /** @param {string} name @param {string} value */
    const pair = (name, value) =>
      el("div", {}, el("dt", {}, name), el("dd", {}, el("span", { className: "mono" }, value)));
    const facts = el(
      "dl",
      { className: "kv" },
      pair("Map file", feature.path),
      feature.covers.length > 0 && pair("Source globs", feature.covers.join("\n")),
      feature.changed.length > 0 && pair("Changed files", feature.changed.join("\n")),
    );
    const matches = el(
      "details",
      {},
      el("summary", {}, count(feature.files.length, "matching file")),
    );
    matches.addEventListener(
      "toggle",
      () => {
        matches.append(
          el("pre", { className: "paths mono", tabIndex: 0 }, feature.files.join("\n")),
        );
      },
      { once: true },
    );
    pending.replaceWith(
      el("div", {}, facts, feature.files.length > 0 && matches),
      el(
        "div",
        { className: "runner" },
        el("h3", {}, "Runner command"),
        el("pre", { className: "panel" }, feature.command),
      ),
      body,
    );
  } catch (error) {
    pending.replaceWith(el("p", { className: "error", role: "alert" }, host.errorText(error)));
  }
}

/**
 * @param {PluginUiHost} host
 * @param {Scope} scope
 * @param {Feature} feature
 * @param {number} index
 */
function featureRow(host, scope, feature, index) {
  const { el } = host;
  const state = STATUS[feature.status];
  const panel = el("div", { className: "detail", id: `feature-${index}`, hidden: true });
  const button = el(
    "button",
    {
      className: "entry",
      type: "button",
      "aria-controls": panel.id,
      "aria-expanded": "false",
      onclick: toggle,
    },
    el(
      "span",
      {},
      el("strong", {}, feature.title || feature.key),
      feature.title !== "" && el("span", { className: "mono" }, feature.key),
    ),
    el(
      "span",
      { className: "state", "data-status": feature.status },
      el("span", {
        className: "lamp",
        "data-s": state.lamp,
        "data-green": feature.status === "verified" ? "" : null,
        "aria-hidden": "true",
      }),
      state.label,
    ),
    el(
      "span",
      { className: "last" },
      el("span", {}, "Last verified: "),
      feature.lastVerified === null
        ? "Never"
        : el("time", { dateTime: feature.lastVerified }, feature.lastVerified),
    ),
    el(
      "span",
      { className: "matches" },
      `${count(feature.fileCount, "file")} from ${count(feature.covers.length, "glob")}`,
      feature.covers.length > 0 && el("span", { className: "mono" }, feature.covers[0]),
    ),
    feature.changed.length > 0 &&
      el(
        "span",
        { className: "changed meta" },
        "Changed: ",
        el("span", { className: "mono" }, feature.changed[0]),
        feature.changed.length > 1 ? ` (+${feature.changed.length - 1} more)` : "",
      ),
    feature.problems.length > 0 && el("span", { className: "issues" }, feature.problems.join("\n")),
  );
  function toggle() {
    panel.hidden = !panel.hidden;
    button.setAttribute("aria-expanded", String(!panel.hidden));
    panel.replaceChildren();
    if (panel.hidden) return;
    const pending = el("p", { className: "meta", role: "status" }, "Reading feature…");
    panel.append(pending);
    void readFeature(host, scope, feature.key, pending);
  }
  const text = [feature.title, feature.key, feature.path, ...feature.covers, ...feature.changed]
    .join("\n")
    .toLowerCase();
  return { feature, text, item: el("li", {}, button, panel), panel, toggle };
}

/** @param {PluginUiHost} host @param {Listing} data */
function mapping(host, { project, checkpoint, features }) {
  const { el } = host;
  const action = checkpoint ? "update" : "create";
  const message = el("p", { className: "meta message", role: "status" });
  const error = el("p", { className: "error", role: "alert", hidden: true });
  const button = el(
    "button",
    { type: "button", className: "button" },
    checkpoint ? "Update feature map" : "Create feature map",
  );
  button.onclick = async () => {
    button.disabled = true;
    message.textContent = "Opening Build task…";
    error.hidden = true;
    try {
      const result = /** @type {{current: true} | {id: string}} */ (
        await host.rpc("feature-map.start", { project, action })
      );
      if (!button.isConnected) return;
      if ("id" in result) host.navigate(`/build/${result.id}`);
      else message.textContent = "No source changes since the last update.";
    } catch (failure) {
      message.textContent = "";
      error.textContent = host.errorText(failure);
      error.hidden = false;
    } finally {
      button.disabled = false;
    }
  };
  /** @param {string} hash */
  const revision = (hash) => el("code", { className: "mono", title: hash }, hash.slice(0, 12));
  return el(
    "div",
    { className: "mapping" },
    el(
      "div",
      { className: "top" },
      checkpoint
        ? el(
            "p",
            {},
            "Created at ",
            revision(checkpoint.createdCommit),
            ". Mapped through ",
            revision(checkpoint.lastCommit),
            ".",
          )
        : el(
            "p",
            {},
            features.length
              ? "Set a starting commit for the existing maps."
              : "No feature maps yet.",
          ),
      button,
    ),
    el(
      "p",
      { className: "meta" },
      checkpoint
        ? "Opens a Build task for the committed diff only. "
        : "Opens a Build task for the whole project. ",
      "Or run ",
      el("code", { className: "mono" }, `/fctry:feature-map ${action} ${project}`),
      " in your agent.",
    ),
    message,
    error,
  );
}

/** The filters keep their focus and values across a refresh. Filtering never reads the repo.
 * @param {PluginUiHost} host
 */
function explorer(host) {
  const { el } = host;
  const notices = el("div", { className: "notices" });
  const search = el("input", {
    type: "search",
    className: "control",
    placeholder: "Search features or globs",
    "aria-label": "Search features or globs",
    oninput: filter,
  });
  const status = el(
    "select",
    { className: "control", "aria-label": "Feature status", onchange: filter },
    el("option", { value: "" }, "All statuses"),
    ...Object.entries(STATUS).map(([value, state]) => el("option", { value }, state.label)),
  );
  const result = el("span", { className: "meta", role: "status" });
  const filters = el(
    "div",
    { className: "filters" },
    search,
    el("span", { className: "select" }, status),
    result,
  );
  const ledger = el("ul", { className: "ledger", "aria-label": "Features" });
  const table = el(
    "div",
    {},
    el(
      "div",
      { className: "columns meta", "aria-hidden": "true" },
      ...["Feature", "Status", "Last verified", "Source coverage"].map((label) =>
        el("span", {}, label),
      ),
    ),
    ledger,
  );
  const empty = el("p", { className: "meta" });
  const node = el("div", { className: "stack", hidden: true }, notices, filters, table, empty);
  /** @type {ReturnType<typeof featureRow>[]} */
  let rows = [];

  function filter() {
    const query = search.value.trim().toLowerCase();
    let shown = 0;
    for (const row of rows) {
      row.item.hidden =
        (status.value !== "" && row.feature.status !== status.value) || !row.text.includes(query);
      if (!row.item.hidden) shown++;
    }
    table.hidden = shown === 0;
    result.textContent =
      shown === rows.length
        ? count(shown, "feature")
        : `${shown} of ${count(rows.length, "feature")}`;
    empty.hidden = shown !== 0;
    if (shown === 0) empty.textContent = "No features match these filters.";
  }

  /** @param {Scope} scope @param {Listing} data */
  function show(scope, data) {
    const tab = "task" in scope;
    notices.replaceChildren();
    if (!tab) notices.append(mapping(host, data));
    const { covered, total } = data.coverage;
    if (!tab && total > 0) {
      notices.append(
        el(
          "div",
          { className: "coverage" },
          `${covered} of ${count(total, "file")} mapped in the current checkout`,
          el(
            "span",
            { className: "track", "aria-hidden": "true" },
            el("span", { style: `width: ${(100 * covered) / total}%` }),
          ),
        ),
      );
    }
    if (data.problems.length > 0) {
      notices.append(el("p", { className: "error" }, data.problems.join("\n")));
    }
    if (tab && data.uncovered.length > 0) {
      notices.append(
        el(
          "section",
          { className: "gaps" },
          el("h3", {}, `Uncovered changes (${data.uncovered.length})`),
          el("pre", { className: "paths mono", tabIndex: 0 }, data.uncovered.join("\n")),
        ),
      );
    }
    const expanded = new Set();
    for (const row of rows) {
      if (!row.item.hidden && !row.panel.hidden) expanded.add(row.feature.key);
    }
    rows = [];
    ledger.replaceChildren();
    for (const feature of data.features) {
      if (tab && !feature.affected) continue;
      const row = featureRow(host, scope, feature, rows.length);
      rows.push(row);
      ledger.append(row.item);
      if (expanded.has(feature.key)) row.toggle();
    }
    filters.hidden = rows.length === 0;
    filter();
    if (!tab && !rows.length) {
      empty.hidden = true;
    } else if (data.features.length === 0) {
      empty.replaceChildren(
        "No feature maps yet — use ",
        el("code", { className: "mono" }, "/fctry:feature-map"),
        " to map the first feature.",
      );
    } else if (rows.length === 0) {
      empty.textContent = "No mapped features are affected by this task.";
    }
    node.hidden = false;
  }
  return { node, show };
}

class FeatureMap extends HTMLElement {
  #root = this.attachShadow({ mode: "open" });
  /** @type {PluginUiHost | undefined} */
  #host;
  /** @type {Project | null | undefined} null means the sidebar is on All projects. */
  #project;
  /** @type {TaskDetail | undefined} */
  #task;
  /** @type {ReturnType<FeatureMap["build"]> | undefined} */
  #ui;
  #request = 0;

  /** @param {PluginUiHost} value */
  set fctry(value) {
    if (this.#host === value) return;
    this.#host = value;
    this.#root.adoptedStyleSheets = [value.styles, sheet];
    if (!this.#ui) this.#start();
  }

  /** @param {Project | null} value */
  set project(value) {
    if (
      this.#project !== undefined &&
      this.#project?.id === value?.id &&
      this.#project?.repoPath === value?.repoPath &&
      this.#project?.name === value?.name
    )
      return;
    this.#project = value;
    this.#start();
  }

  /** @param {TaskDetail} value */
  set task(value) {
    const last = this.#task;
    this.#task = value;
    if (last?.id !== value.id || last.worktree_path !== value.worktree_path) {
      this.#start();
    } else if (
      last.updated_at !== value.updated_at ||
      last.base_ref !== value.base_ref ||
      last.gate?.finishedAt !== value.gate?.finishedAt
    ) {
      void this.#load();
    }
  }

  connectedCallback() {
    this.#start();
  }

  disconnectedCallback() {
    this.#request++;
    this.#ui = undefined;
  }

  #start() {
    if (!this.isConnected || !this.#host || (this.#project === undefined && !this.#task)) return;
    this.#ui = this.build(this.#host);
    this.#root.replaceChildren(...this.#ui.roots);
    void this.#load();
  }

  /** @param {PluginUiHost} host */
  build(host) {
    const { el } = host;
    const picker = el(
      "select",
      { className: "control", "aria-label": "Project", disabled: true },
      el("option", { value: "" }, "Choose a project"),
    );
    const mode = el("span", { className: "meta" });
    const refresh = el("button", {
      className: "button",
      "data-variant": "text",
      type: "button",
      textContent: "Refresh",
      onclick: () => void this.#load(),
    });
    const top = el(
      "div",
      { className: "top" },
      this.#project === null
        ? el("span", { className: "select" }, picker)
        : el("h2", {}, this.#project?.name ?? "Affected features"),
      mode,
      refresh,
    );
    const message = el("p", { className: "message meta", role: "status" });
    const error = el("p", { className: "error message", role: "alert" });
    const map = explorer(host);
    const ui = {
      roots: [top, message, error, map.node],
      picker,
      mode,
      message,
      error,
      refresh,
      map,
    };
    picker.onchange = () => {
      const next = explorer(host);
      ui.map.node.replaceWith(next.node);
      ui.map = next;
      void this.#load();
    };
    return ui;
  }

  async #load() {
    const host = this.#host;
    const ui = this.#ui;
    if (!ui || !host) return;
    const request = ++this.#request;
    const project = this.#project?.id ?? ui.picker.value;
    const scope = this.#task ? { task: this.#task.id } : project ? { project } : null;
    ui.refresh.disabled = true;
    ui.mode.textContent = "";
    ui.error.textContent = "";
    ui.error.hidden = true;
    ui.message.textContent = scope ? "Reading feature map…" : "Loading projects…";
    try {
      if (scope === null) {
        const projects = /** @type {Project[]} */ (await host.rpc("project.list", {}));
        if (request !== this.#request) return;
        ui.picker.replaceChildren(host.el("option", { value: "" }, "Choose a project"));
        for (const entry of projects) {
          ui.picker.append(host.el("option", { value: entry.id }, entry.name));
        }
        ui.picker.disabled = projects.length === 0;
        ui.message.textContent =
          projects.length === 0
            ? "Add a project to see its feature map."
            : "Choose a project to read its current checkout.";
      } else {
        const data = /** @type {Listing} */ (await host.rpc("feature-map.list", scope));
        if (request !== this.#request) return;
        ui.message.textContent = "";
        ui.mode.textContent = `Gate mode: ${data.mode}`;
        ui.map.show(scope, data);
      }
    } catch (error) {
      if (request !== this.#request) return;
      ui.map.node.hidden = true;
      ui.message.textContent = "";
      ui.error.textContent = host.errorText(error);
      ui.error.hidden = false;
    } finally {
      if (request === this.#request) ui.refresh.disabled = false;
    }
  }
}

if (customElements.get(VIEW) === undefined) customElements.define(VIEW, FeatureMap);
if (customElements.get(TAB) === undefined) customElements.define(TAB, class extends FeatureMap {});
