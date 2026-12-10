// @ts-check
// A browser ES module: the view `fctry-github-settings` of the GitHub connector. fctry sets
// `project` and `fctry` on the element, again on every change. The view covers every project,
// so the selected one changes nothing here. The structure is built once; every change only
// updates values, so focus and a typed token stay where they are.
/** @import { PluginUiHost } from "@fctry/plugin-sdk" */
const TAG = "fctry-github-settings";

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
*, *::before, *::after { box-sizing: border-box; }
:host { display: grid; gap: 2.5rem; max-width: 44rem; }
section { display: grid; gap: 1rem; min-width: 0; }
h2, p, ul, dl { margin: 0; }
h2 { font-size: var(--fs-object); font-weight: 700; line-height: 1.25; }
[hidden] { display: none !important; }
.control.short { width: 8rem; }
.select { width: 12rem; }
.row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.5rem 1.5rem; }
.start { justify-self: start; }
.projects { display: grid; padding: 0; border-top: 1px solid var(--line); list-style: none; }
.projects li {
  display: grid;
  gap: 0.25rem;
  padding-block: 0.75rem;
  border-bottom: 1px solid var(--line);
  font-size: var(--fs-card);
}
.projects strong { font-weight: 700; }
`);

/**
 * What `github.status` answers.
 * @typedef {object} Status
 * @property {boolean} connected
 * @property {string | null} login
 * @property {{ reviews: boolean, dependabot: boolean, intervalMinutes: number, merge: boolean, mergeMethod: string }} settings
 * @property {{ id: string, name: string, repo: string | null }[]} projects
 * @property {Sync | null} lastSync
 */

/**
 * @typedef {object} Sync
 * @property {string} at
 * @property {{ project: string, created: { id: string, kind: string, title: string }[], error: string | null }[]} projects
 * @property {string | null} error
 */

/** @typedef {"connection" | "intake" | "writing" | "sync"} Section */

/**
 * @param {number} count
 * @param {string} word
 */
const plural = (count, word) => `${String(count)} ${word}${count === 1 ? "" : "s"}`;

const METHODS = { squash: "Squash", merge: "Merge commit", rebase: "Rebase" };

class Settings extends HTMLElement {
  /** @type {PluginUiHost | null} */
  #fctry = null;
  /** @type {Status | null} The `github.status` result; null until it arrived. */
  #status = null;
  #busy = false;
  /** @type {{ section: Section, text: string } | null} The sentence of a failed action. */
  #error = null;
  /** @type {ReturnType<Settings["build"]> | null} */
  #ui = null;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  /** @param {PluginUiHost} value */
  set fctry(value) {
    const first = this.#fctry === null;
    this.#fctry = value;
    if (this.shadowRoot === null) return;
    this.shadowRoot.adoptedStyleSheets = [value.styles, sheet];
    if (first) {
      this.#ui = this.build(value);
      this.shadowRoot.append(...this.#ui.roots);
      void this.#act("connection", () => this.#load());
    }
  }

  /** @returns {PluginUiHost} */
  get #host() {
    if (this.#fctry === null) throw new Error("fctry is not set yet");
    return this.#fctry;
  }

  async #load() {
    this.#status = /** @type {Status} */ (await this.#host.rpc("github.status", {}));
  }

  /**
   * Runs one action with the controls disabled; a failure shows in `section`.
   * @param {Section} section
   * @param {() => Promise<void>} work
   */
  async #act(section, work) {
    this.#busy = true;
    this.#error = null;
    this.#update();
    try {
      await work();
    } catch (error) {
      this.#error = { section, text: this.#host.errorText(error) };
    }
    this.#busy = false;
    this.#update();
  }

  async #sync() {
    await this.#host.rpc("github.sync", {});
    await this.#load();
  }

  /** @param {string} token */
  #connect(token) {
    return this.#act("connection", async () => {
      const { error, ...status } = /** @type {Status & { error: string | null }} */ (
        await this.#host.rpc("github.connect", { token })
      );
      this.#status = status;
      if (error !== null) throw new Error(error);
      if (this.#ui !== null) this.#ui.token.value = "";
      await this.#sync();
    });
  }

  /**
   * @param {Record<string, unknown>} patch
   * @param {Section} section
   */
  #configure(patch, section) {
    return this.#act(section, async () => {
      this.#status = /** @type {Status} */ (await this.#host.rpc("github.configure", patch));
    });
  }

  /**
   * The static structure: every control exists once and keeps its identity.
   * @param {PluginUiHost} fctry
   */
  build(fctry) {
    const { el } = fctry;
    /** @param {Section} section */
    const alert = (section) =>
      el("p", { className: "error", role: "alert", hidden: true, "data-section": section });
    /**
     * @param {"reviews" | "dependabot" | "merge"} id
     * @param {string} label
     * @param {string} hint
     * @param {Section} section
     */
    const check = (id, label, hint, section) => {
      const input = el("input", {
        id,
        type: "checkbox",
        "aria-describedby": `${id}-hint`,
        onchange: () => void this.#configure({ [id]: input.checked }, section),
      });
      const row = el(
        "div",
        { className: "check" },
        input,
        el("label", { htmlFor: id, textContent: label }),
        el("p", { id: `${id}-hint`, className: "meta", textContent: hint }),
      );
      return { input, row };
    };

    const account = el("dd");
    const disconnect = el("button", {
      className: "button start",
      "data-variant": "text",
      type: "button",
      textContent: "Disconnect",
      onclick: () =>
        void this.#act("connection", async () => {
          this.#status = /** @type {Status} */ (await this.#host.rpc("github.disconnect", {}));
        }),
    });
    const connected = el(
      "div",
      { className: "field" },
      el("dl", { className: "kv" }, el("div", {}, el("dt", { textContent: "Account" }), account)),
      el("p", {
        className: "meta",
        textContent:
          "The token is kept as a plugin secret in a file only you can read on this machine, and sent to api.github.com only.",
      }),
      disconnect,
    );
    const token = el("input", {
      id: "token",
      className: "control mono",
      type: "password",
      autocomplete: "off",
      spellcheck: false,
      required: true,
      "aria-describedby": "token-hint",
    });
    const connect = el("button", {
      className: "button start",
      type: "submit",
      textContent: "Connect",
    });
    const form = el(
      "form",
      {
        className: "field",
        onsubmit: (/** @type {SubmitEvent} */ event) => {
          event.preventDefault();
          void this.#connect(token.value);
        },
      },
      el("label", { className: "label", htmlFor: "token", textContent: "Personal access token" }),
      token,
      el("p", {
        id: "token-hint",
        className: "meta",
        textContent:
          "Fine-grained token: the repository permissions Pull requests, Checks, Commit statuses and Contents, each read-only. Classic token: the repo scope. The token is kept as a plugin secret on this machine.",
      }),
      connect,
    );
    const connectionAlert = alert("connection");
    const connection = el(
      "section",
      { hidden: true },
      el("h2", { textContent: "Connection" }),
      connected,
      form,
      connectionAlert,
    );

    const reviews = check(
      "reviews",
      "Pull requests that wait for your review",
      "Each becomes a Review task. Drafts and requests to a team are left out.",
      "intake",
    );
    const dependabot = check(
      "dependabot",
      "Dependabot pull requests",
      "Each becomes a Maintain task whose card shows the CI steps, merge conflicts and how far it is behind its base.",
      "intake",
    );
    const interval = el("input", {
      id: "interval",
      className: "control short",
      type: "number",
      min: "0",
      max: "1440",
      step: "1",
      "aria-describedby": "interval-hint",
      onchange: () => {
        const minutes = interval.valueAsNumber;
        if (Number.isInteger(minutes)) void this.#configure({ intervalMinutes: minutes }, "intake");
      },
    });
    const intakeAlert = alert("intake");
    const intake = el(
      "section",
      { hidden: true },
      el("h2", { textContent: "What comes in" }),
      reviews.row,
      dependabot.row,
      el(
        "div",
        { className: "field" },
        el("label", {
          className: "label",
          htmlFor: "interval",
          textContent: "Minutes between syncs",
        }),
        interval,
        el("p", {
          id: "interval-hint",
          className: "meta",
          textContent: "0 turns the automatic sync off.",
        }),
      ),
      intakeAlert,
    );

    const merge = check(
      "merge",
      "Approve and merge Maintain pull requests from fctry",
      "Off: fctry only reads from GitHub. On: Maintain cards offer Approve and merge via API. It asks first, and it is refused while the pull request has merge conflicts or its CI is failing or still running. The token then needs write access: the repository permissions Pull requests and Contents (fine-grained) or the repo scope (classic).",
      "writing",
    );
    const method = el(
      "select",
      {
        id: "merge-method",
        className: "control",
        onchange: () => void this.#configure({ mergeMethod: method.value }, "writing"),
      },
      ...Object.entries(METHODS).map(([value, textContent]) =>
        el("option", { value, textContent }),
      ),
    );
    const methodField = el(
      "div",
      { className: "field" },
      el("label", { className: "label", htmlFor: "merge-method", textContent: "Merge method" }),
      el("span", { className: "select" }, method),
    );
    const writingAlert = alert("writing");
    const writing = el(
      "section",
      { hidden: true },
      el("h2", { textContent: "Approve and merge" }),
      merge.row,
      methodField,
      writingAlert,
    );

    const list = el("ul", { className: "projects" });
    const noProjects = el("p", {
      className: "meta",
      textContent: 'No project yet. Add one with "fctry project add <path>".',
    });
    const syncError = el("p", { className: "error", hidden: true });
    const syncAlert = alert("sync");
    const syncNow = el("button", {
      className: "button",
      type: "button",
      textContent: "Sync now",
      onclick: () => void this.#act("sync", () => this.#sync()),
    });
    const syncStatus = el("span", { className: "meta", role: "status" });
    const projects = el(
      "section",
      { hidden: true },
      el("h2", { textContent: "Projects" }),
      noProjects,
      list,
      syncError,
      syncAlert,
      el("div", { className: "row" }, syncNow, syncStatus),
    );

    return {
      roots: [connection, intake, writing, projects],
      sections: [connection, intake, writing, projects],
      alerts: [connectionAlert, intakeAlert, writingAlert, syncAlert],
      account,
      connected,
      form,
      token,
      connect,
      disconnect,
      reviews: reviews.input,
      dependabot: dependabot.input,
      interval,
      merge: merge.input,
      method,
      methodField,
      list,
      noProjects,
      syncError,
      syncNow,
      syncStatus,
    };
  }

  /** Puts the status and the busy state into the existing controls. */
  #update() {
    const ui = this.#ui;
    if (ui === null) return;
    const status = this.#status;
    const busy = this.#busy;
    for (const alert of ui.alerts) {
      const shown = this.#error?.section === alert.dataset.section;
      alert.hidden = !shown;
      alert.textContent = shown ? (this.#error?.text ?? "") : "";
    }
    // Before the first answer only a failure to load shows.
    ui.sections.forEach((section, index) => {
      section.hidden = status === null && index > 0;
    });
    ui.connected.hidden = status?.connected !== true;
    ui.form.hidden = status?.connected === true || status === null;
    if (status === null) return;

    ui.account.textContent = `@${status.login ?? ""}`;
    for (const control of [ui.token, ui.connect, ui.disconnect, ui.reviews, ui.dependabot]) {
      control.disabled = busy;
    }
    ui.interval.disabled = busy;
    ui.merge.disabled = busy;
    ui.method.disabled = busy;
    const { settings } = status;
    ui.reviews.checked = settings.reviews;
    ui.dependabot.checked = settings.dependabot;
    // A field being typed into keeps what is typed.
    if (this.shadowRoot?.activeElement !== ui.interval) {
      ui.interval.value = String(settings.intervalMinutes);
    }
    ui.merge.checked = settings.merge;
    ui.method.value = settings.mergeMethod;
    ui.methodField.hidden = !settings.merge;
    this.#projects(status);
  }

  /** @param {Status} status */
  #projects(status) {
    const ui = this.#ui;
    if (ui === null) return;
    const { el } = this.#host;
    const { connected, projects, lastSync } = status;
    const synced = new Map((lastSync?.projects ?? []).map((entry) => [entry.project, entry]));
    const created = [...synced.values()].reduce((sum, entry) => sum + entry.created.length, 0);
    ui.noProjects.hidden = projects.length > 0;
    ui.list.hidden = projects.length === 0;
    ui.list.replaceChildren(
      ...projects.map((project) => {
        const entry = synced.get(project.id);
        const fresh = entry?.created ?? [];
        return el(
          "li",
          {},
          el(
            "div",
            { className: "row" },
            el("strong", { textContent: project.name }),
            project.repo === null
              ? el("span", {
                  className: "meta",
                  textContent: "The remote origin is not a github.com repository.",
                })
              : el("span", { className: "mono", textContent: project.repo }),
          ),
          entry?.error == null ? null : el("p", { className: "error", textContent: entry.error }),
          fresh.length === 0
            ? null
            : el(
                "div",
                { className: "row" },
                el("span", { className: "meta", textContent: "New in the last sync:" }),
                ...fresh.map((task) =>
                  el("button", {
                    className: "button",
                    "data-variant": "text",
                    type: "button",
                    textContent: `${task.id} ${task.title}`,
                    onclick: () => this.#host.navigate(`/${task.kind}/${task.id}`),
                  }),
                ),
              ),
        );
      }),
    );
    ui.syncError.hidden = lastSync?.error == null;
    ui.syncError.textContent = lastSync?.error ?? "";
    ui.syncNow.disabled = this.#busy || !connected;
    ui.syncStatus.textContent = this.#busy
      ? "Working."
      : lastSync === null
        ? "Never synced."
        : `Last sync ${new Date(lastSync.at).toLocaleString()}: ${plural(created, "new task")}.`;
  }
}

if (customElements.get(TAG) === undefined) customElements.define(TAG, Settings);
