// @ts-check
// A browser ES module: the view `fctry-knowledge-library` of the knowledge base. fctry sets
// `project` (the project chosen in the sidebar, or null) and `fctry` on the element, again on
// every change. Everything it shows comes from the `knowledge.*` commands.
/** @import { PluginUiHost, Project } from "@fctry/plugin-sdk" */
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

.mono { overflow-wrap: anywhere; }
.row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 1rem; }
.actions { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.5rem 1.5rem; }
.split {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.75rem 2rem;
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

.form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.25rem; max-width: 46rem; }
textarea.control { min-height: 22rem; font-family: var(--sans); line-height: 1.5; resize: vertical; }
textarea.control.short { min-height: 5.5rem; }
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

`);

/**
 * The host's element builder (`fctry.el`), set when the host hands over `fctry`; the view builds
 * its structure only then.
 * @type {PluginUiHost["el"]}
 */
let el;

/**
 * What the pane shows; `back` and `from` are the view to return to.
 * @typedef {{ kind: "overview" }
 *   | { kind: "space", space: string, folder: string }
 *   | { kind: "search", query: string, back: View }
 *   | { kind: "entry", id: string, from: View }
 *   | { kind: "entry-form", id: string | null, from: View }
 *   | { kind: "space-form", id: string | null, from: View }} View
 */

/**
 * A space as `knowledge.spaces` lists it.
 * @typedef {object} Space
 * @property {string} id
 * @property {string} kind
 * @property {string} title
 * @property {string} description
 * @property {boolean} registered
 * @property {number} entries
 * @property {string | null} updated
 * @property {{ path: string, entries: number }[]} folders
 */

/** @typedef {{ root: string, entries: number, spaces: Space[] }} Spaces */

/**
 * An entry as `knowledge.get` returns it, with its body rendered by the host.
 * @typedef {object} Entry
 * @property {string} id
 * @property {string} space
 * @property {string} folder
 * @property {string} title
 * @property {string[]} tags
 * @property {string | null} source
 * @property {string} updated
 * @property {string | null} by
 * @property {string} body
 * @property {string} file
 * @property {HTMLDivElement} rendered
 */

/**
 * An entry of a listing or a search result (a search result has `snippet` and `marks`).
 * @typedef {{ id: string, title: string, tags: string[], updated: string, by?: string | null, snippet?: string, marks?: [number, number][] }} ListItem
 */

/**
 * A row of the spaces tree: a space or a folder of one.
 * @typedef {object} TreeRow
 * @property {undefined} [heading]
 * @property {string} key
 * @property {string} space
 * @property {string} folder
 * @property {number} level
 * @property {string} name
 * @property {string | null} note
 * @property {number} count
 * @property {boolean} expandable
 * @property {boolean} open
 * @property {boolean} current
 */

/**
 * The values of the open form: an entry's or a space's.
 * @typedef {{ title: string, space?: string, folder?: string, tags?: string, source?: string, body?: string, kind?: string, description?: string }} Form
 */

/**
 * @param {number} count
 * @param {string} one
 * @param {string} many
 */
const counted = (count, one, many) => `${String(count)} ${count === 1 ? one : many}`;

/**
 * A duration as the app says it: `41 min`, `3 h`, `4 d`. Under a minute counts as `1 min`.
 * @param {number} ms
 */
function duration(ms) {
  const minutes = Math.max(1, Math.floor(ms / MINUTE));
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.floor(ms / HOUR);
  return hours < 48 ? `${String(hours)} h` : `${String(Math.floor(hours / 24))} d`;
}

/**
 * `changed 3 d ago by agent`; who changed it is left out when nobody is recorded.
 * @param {{ by?: string | null, updated: string }} meta
 */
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

/**
 * The id of a shared space made from its title: lower case with dashes, as the server slugs.
 * @param {string} title
 */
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

/**
 * Focuses an element a query found, when it found one.
 * @param {Element | null} element
 * @param {FocusOptions} [options]
 */
function focusOn(element, options) {
  if (element instanceof HTMLElement) element.focus(options);
}

/**
 * The tree's rows as elements, in order.
 * @param {HTMLElement} tree
 * @returns {HTMLElement[]}
 */
const nodesOf = (tree) =>
  [...tree.querySelectorAll(".node")].filter((node) => node instanceof HTMLElement);

// ---------------------------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------------------------

class Library extends HTMLElement {
  /** @type {PluginUiHost | null} */
  #fctry = null;
  /** @type {Project | null} The project chosen in the sidebar; null for all projects. */
  #project = null;
  #projectSeen = false;
  /** @type {Spaces | null} The `knowledge.spaces` result; null until it arrived. */
  #spaces = null;
  /**
   * What the pane shows: `overview`, `space` (`space`, `folder`), `search` (`query`, `back`),
   * `entry` (`id`, `from`), `entry-form` (`id` or null, `from`) or `space-form` (`id` or null,
   * `from`). `back` and `from` are the view to return to.
   */
  /** @type {View} */
  #view = { kind: "overview" };
  /** @type {any} The listing, search result or entry of the view (the server's answer). */
  #data = null;
  /** @type {Form | null} The values of the open form. */
  #form = null;
  #busy = false;
  /** @type {string | null} */
  #error = null;
  /** The sentence of the last finished action (`Deleted "..."`). */
  #notice = "";
  /** Whether the question before a delete or a removal is open. */
  #asking = false;
  /** The expanded rows of the tree: a space id, or `<space id>|<folder>`. */
  /** @type {Set<string>} */
  #open = new Set();
  /** @type {string | null} The row of the tree the keyboard is on. */
  #treeKey = null;
  /** Whether a search with a project chosen stays in it and the shared spaces. */
  #onlyProject = true;
  /** Whether `Browse spaces` is open on a narrow screen. */
  #browse = false;
  #request = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #timer = undefined;
  #wide = window.matchMedia(WIDE);
  // Built by `#build` once the host is there; nothing reads them before.
  /** @type {HTMLInputElement} */
  #query = /** @type {HTMLInputElement} */ (/** @type {unknown} */ (null));
  /** @type {HTMLButtonElement} */
  #add = /** @type {HTMLButtonElement} */ (/** @type {unknown} */ (null));
  /** @type {HTMLParagraphElement} */
  #sum = /** @type {HTMLParagraphElement} */ (/** @type {unknown} */ (null));
  /** @type {HTMLElement} */
  #side = /** @type {HTMLElement} */ (/** @type {unknown} */ (null));
  /** @type {HTMLParagraphElement} */
  #status = /** @type {HTMLParagraphElement} */ (/** @type {unknown} */ (null));
  /** @type {HTMLElement} */
  #pane = /** @type {HTMLElement} */ (/** @type {unknown} */ (null));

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
    this.attachShadow({ mode: "open" });
  }

  /** The static structure, built once the host handed over `fctry` (and with it `el`). */
  #build() {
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
    this.#root.append(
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

  /** @param {PluginUiHost} value */
  set fctry(value) {
    const first = this.#fctry === null;
    this.#fctry = value;
    this.#root.adoptedStyleSheets = [value.styles, sheet];
    if (first) {
      el = value.el;
      this.#build();
      void this.#show(this.#view);
    }
  }

  /** The host; set before anything loads. */
  get #host() {
    if (this.#fctry === null) throw new Error("fctry is not set yet");
    return this.#fctry;
  }

  /** The open shadow root the constructor attached. */
  get #root() {
    if (this.shadowRoot === null) throw new Error("no shadow root");
    return this.shadowRoot;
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

  /**
   * @param {string} name
   * @param {Record<string, unknown>} input
   * @returns {Promise<any>}
   */
  #rpc(name, input) {
    return this.#host.rpc(`knowledge.${name}`, input);
  }

  /**
   * What a view shows, from the server.
   * @param {View} view
   */
  async #fetch(view) {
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
      case "entry": {
        // The body is rendered once per load, by the host's Markdown pipeline.
        const entry = await this.#rpc("get", { id: view.id });
        return { ...entry, rendered: await this.#host.markdown(entry.body) };
      }
      default:
        return null;
    }
  }

  /**
   * Loads the spaces and what `view` shows, then shows it. A failure keeps the view that was
   * open and says why above it; `keep` leaves the notice and an open question as they are.
   */
  /**
   * @param {View} view
   * @param {{ notice?: string, keep?: boolean }} [options]
   */
  async #show(view, { notice = "", keep = false } = {}) {
    this.#request += 1;
    const request = this.#request;
    if (!keep) {
      this.#notice = notice;
      this.#asking = false;
    }
    /** @type {string | null} */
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
      error = this.#host.errorText(failure);
    }
    if (!keep || error !== null) this.#error = error;
    this.#render();
  }

  /**
   * Runs one write with the controls disabled; a failure shows above the pane's content.
   * @param {() => Promise<void>} work
   */
  async #act(work) {
    this.#busy = true;
    this.#error = null;
    this.#render();
    try {
      await work();
    } catch (error) {
      this.#error = this.#host.errorText(error);
    }
    this.#busy = false;
    this.#render();
  }

  /** Searches for what the query line holds; under two characters the listing before it returns. */
  #search() {
    clearTimeout(this.#timer);
    if (this.#form !== null) return;
    const query = this.#query.value.trim();
    const view = this.#view;
    const back = view.kind === "search" ? view.back : this.#place();
    if (query.length >= 2) void this.#show({ kind: "search", query, back });
    else if (view.kind === "search") void this.#show(back);
  }

  /**
   * The listing the open view belongs to: where `Discard changes` and a cleared search return.
   * @returns {View}
   */
  #place() {
    const view = this.#view;
    if (view.kind === "overview" || view.kind === "space") return view;
    if (view.kind === "search") return view.back;
    if (view.kind === "entry" && this.#data !== null) {
      return { kind: "space", space: this.#data.space, folder: this.#data.folder };
    }
    return view.from;
  }

  /**
   * The space and folder the tree marks for a view; null when it marks none.
   * @param {View} view
   * @returns {{ space: string, folder: string } | null}
   */
  #marked(view = this.#view) {
    if (view.kind === "space") return view;
    if (view.kind === "entry" && this.#data !== null) return this.#data;
    return null;
  }

  /**
   * Opens the tree down to the row of `view`.
   * @param {View} view
   */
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

  /** @param {string} id */
  #space(id) {
    return this.#spaces?.spaces.find((space) => space.id === id) ?? null;
  }

  /** The spaces an entry can be added to: registered projects and shared spaces. */
  #writable() {
    return (this.#spaces?.spaces ?? []).filter((space) => space.registered);
  }

  // -------------------------------------------------------------------------------------------
  // Forms
  // -------------------------------------------------------------------------------------------

  /**
   * Opens the entry form: empty for a new entry (`entry` null), else with the entry's values.
   * @param {Entry | null} entry
   */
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
      ].find((id) => id !== undefined && writable.includes(id));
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
    const view = this.#view;
    const form = this.#form;
    if (view.kind !== "entry-form" || form === null) return;
    const { id, from } = view;
    const folder = form.folder ?? "";
    const source = form.source ?? "";
    const tags = (form.tags ?? "")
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
              ...(folder.trim() === "" ? {} : { folder: folder.trim() }),
              ...(tags.length === 0 ? {} : { tags }),
              ...(source.trim() === "" ? {} : { source }),
            })
          : await this.#rpc("update", {
              id,
              title: form.title,
              body: form.body,
              tags,
              source,
            });
      this.#form = null;
      await this.#show(
        // An entry edited from its reader goes back to where the reader was opened from.
        { kind: "entry", id: saved.id, from: from.kind === "entry" ? from.from : from },
        { notice: `Saved "${saved.title}".` },
      );
    });
  }

  /**
   * Opens the space form: empty for a new shared space (`space` null).
   * @param {Space | null} space
   */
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
    const view = this.#view;
    if (view.kind !== "space-form" || form === null) return;
    const id = view.id?.slice("shared/".length) ?? slugOf(form.title);
    return this.#act(async () => {
      if (view.id === null && this.#space(`shared/${id}`) !== null) {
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
    const view = this.#view;
    void this.#show("from" in view ? view.from : this.#place());
  }

  /** @param {Entry} entry */
  #deleteEntry(entry) {
    return this.#act(async () => {
      await this.#rpc("delete", { id: entry.id });
      const { spaces } = await this.#rpc("spaces", {});
      const space = /** @type {Space[]} */ (spaces).find(
        (candidate) => candidate.id === entry.space,
      );
      const left = space?.folders.some((folder) => folder.path === entry.folder) === true;
      await this.#show(
        space === undefined
          ? { kind: "overview" }
          : { kind: "space", space: entry.space, folder: left ? entry.folder : "" },
        { notice: `Deleted "${entry.title}".` },
      );
    });
  }

  /** @param {Space} space */
  #removeSpace(space) {
    return this.#act(async () => {
      await this.#rpc("space-remove", { id: space.id.slice("shared/".length) });
      await this.#show({ kind: "overview" }, { notice: `Removed "${space.title}".` });
    });
  }

  // -------------------------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------------------------

  /**
   * @param {string} textContent
   * @param {() => void} onclick
   */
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
    const root = this.#root;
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
    if (inTree) focusOn(this.#side.querySelector('.node[tabindex="0"]'));
    else if (inPane) focusOn(this.#pane.querySelector("[data-focus]"), { preventScroll: true });
  }

  /**
   * The heading of a pane; it takes the focus when the control that had it is gone.
   * @param {string} textContent
   */
  #heading(textContent) {
    return el("h2", { className: "title", tabIndex: -1, "data-focus": "", textContent });
  }

  // The tree ----------------------------------------------------------------------------------

  /** The rows of the tree that show now, in order, with the group headings between them. */
  #rows() {
    const marked = this.#marked();
    /** @type {(TreeRow | { heading: string, key?: undefined })[]} */
    const rows = [];
    for (const [kind, title] of GROUPS) {
      const group = (this.#spaces?.spaces ?? []).filter((space) => space.kind === kind);
      if (group.length === 0) continue;
      rows.push({ heading: title ?? kind ?? "" });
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
            name: parts.at(-1) ?? folder.path,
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

  /**
   * @param {string} key
   * @param {boolean} open
   */
  #toggle(key, open) {
    if (open) this.#open.add(key);
    else this.#open.delete(key);
    this.#treeKey = key;
    this.#renderSide();
    focusOn(this.#side.querySelector('.node[tabindex="0"]'));
  }

  #renderSide() {
    const rows = this.#rows();
    const items = /** @type {TreeRow[]} */ (rows.filter((row) => row.key !== undefined));
    const stop =
      items.find((row) => row.key === this.#treeKey) ??
      items.find((row) => row.current) ??
      items[0];
    const tree = el("div", {
      className: "tree",
      role: "tree",
      "aria-label": "Spaces and folders",
      onfocusin: (/** @type {FocusEvent} */ event) => {
        const target = /** @type {HTMLElement} */ (event.target);
        const key = /** @type {HTMLElement | null} */ (target.closest(".node"))?.dataset.key;
        if (key === undefined) return;
        this.#treeKey = key;
        for (const node of nodesOf(tree)) node.tabIndex = node === target ? 0 : -1;
      },
      onkeydown: (/** @type {KeyboardEvent} */ event) => {
        const nodes = nodesOf(tree);
        const at = nodes.indexOf(/** @type {HTMLElement} */ (event.target));
        const row = items[at];
        if (row === undefined) return;
        /** @type {Record<string, () => void>} */
        const moves = {
          ArrowDown: () => nodes[at + 1]?.focus(),
          ArrowUp: () => nodes[at - 1]?.focus(),
          Home: () => nodes[0]?.focus(),
          End: () => nodes.at(-1)?.focus(),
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
          Enter: () => nodes[at]?.click(),
          " ": () => nodes[at]?.click(),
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
    const view = this.#view;
    switch (view.kind) {
      case "space":
        return this.#spacePane(view);
      case "search":
        return this.#searchPane(view);
      case "entry":
        return this.#reader(view);
      case "entry-form":
        return this.#entryForm(view);
      case "space-form":
        return this.#spaceForm(view);
      default:
        return this.#overview();
    }
  }

  /** @param {string} id */
  #openEntry(id) {
    if (this.#busy) return;
    void this.#show({ kind: "entry", id, from: this.#view });
  }

  /**
   * One entry of a listing or a search result, as one button.
   * @param {ListItem} meta
   */
  #item(meta) {
    const lines = [
      el("strong", { textContent: meta.title }),
      el("span", { className: "mono", textContent: meta.id }),
    ];
    if (meta.snippet !== undefined) {
      const snippet = el("span", { className: "snippet" });
      let last = 0;
      for (const [start, end] of meta.marks ?? []) {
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

  /** @param {ListItem[]} entries */
  #list(entries) {
    return el("ul", { className: "list" }, ...entries.map((entry) => this.#item(entry)));
  }

  /** @param {string} textContent */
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

  /** @param {Extract<View, { kind: "space" }>} view */
  #spacePane(view) {
    const { space: id, folder } = view;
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
          this.#heading(folder === "" ? title : (folder.split("/").at(-1) ?? folder)),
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

  /** @param {Extract<View, { kind: "search" }>} view */
  #searchPane(view) {
    const { query } = view;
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
              onchange: (/** @type {Event} */ event) => {
                this.#onlyProject = /** @type {HTMLInputElement} */ (event.currentTarget).checked;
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

  /** @param {Extract<View, { kind: "entry" }>} view */
  #reader(view) {
    const entry = /** @type {Entry} */ (this.#data);
    const { from } = view;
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
    const body = /** @type {HTMLDivElement} */ (entry.rendered.cloneNode(true));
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

  /**
   * A labelled control whose value lives in the open form under `name`.
   * @param {keyof Form | "file"} name
   * @param {string} label
   * @param {string | null} hint
   * @param {HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement} control
   */
  #field(name, label, hint, control) {
    control.id = name;
    control.disabled = this.#busy;
    const form = this.#form;
    if (control.type !== "file" && name !== "file" && form !== null) {
      control.value = form[name] ?? "";
      control.oninput = () => {
        form[name] = control.value;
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

  /** @param {string} save */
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

  /** @param {Extract<View, { kind: "entry-form" }>} view */
  #entryForm(view) {
    const { id } = view;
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
        const picked = file.files?.[0];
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
        if ((form.source ?? "").trim() === "") {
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
          onsubmit: (/** @type {SubmitEvent} */ event) => {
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

  /** @param {Extract<View, { kind: "space-form" }>} view */
  #spaceForm(view) {
    const { id } = view;
    const slug = el("p", { className: "mono" });
    const title = el("input", {
      className: "control",
      type: "text",
      required: true,
      maxLength: 160,
    });
    const showSlug = () => {
      const made = slugOf(this.#form?.title ?? "");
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
