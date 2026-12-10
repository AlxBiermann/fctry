// A browser ES module: the view `fctry-github-settings` of the GitHub connector. fctry sets
// `project` and `fctry` on the element, again on every change. The view covers every project,
// so the selected one changes nothing here.
const TAG = "fctry-github-settings";

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
*, *::before, *::after { box-sizing: border-box; }
:host { display: grid; gap: 2.5rem; max-width: 44rem; }
section { display: grid; gap: 1rem; min-width: 0; }
h2, p, ul, dl { margin: 0; }
h2 { font-size: var(--fs-object); font-weight: 700; line-height: 1.25; }
input { font: inherit; color: inherit; }
.meta { color: var(--text-quiet); font-size: var(--fs-meta); }
.field { display: grid; gap: 0.35rem; min-width: 0; }
.label { font-size: var(--fs-card); font-weight: 700; }
.control {
  width: 100%;
  min-height: var(--target);
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--control-line);
  border-radius: 0;
  background: var(--bg);
  color: var(--text);
  font-size: var(--fs-card);
}
.control:focus-visible { outline-offset: 0; }
.control.short { width: 8rem; }
.select { position: relative; display: block; width: 12rem; }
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
.check {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 0.25rem 0.75rem;
}
.check input { margin: 0; cursor: pointer; }
.check label { font-size: var(--fs-card); cursor: pointer; }
.check .meta { grid-column: 2; }
.row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.5rem 1.5rem; }
.start { justify-self: start; }
.error {
  padding-left: 0.75rem;
  border-left: 4px solid var(--hold);
  color: var(--hold-text);
  font-size: var(--fs-card);
  font-weight: 700;
  white-space: pre-line;
}
.projects { display: grid; padding: 0; border-top: 1px solid var(--line); list-style: none; }
.projects li {
  display: grid;
  gap: 0.25rem;
  padding-block: 0.75rem;
  border-bottom: 1px solid var(--line);
  font-size: var(--fs-card);
}
.projects strong { font-weight: 700; }
.mono { font-family: var(--mono); font-size: var(--fs-machine); font-stretch: 80%; }
`);

/** An element with its properties (attributes where the element has no such property). */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((child) => child !== null));
  return node;
}

const plural = (count, word) => `${String(count)} ${word}${count === 1 ? "" : "s"}`;

class Settings extends HTMLElement {
  #fctry = null;
  /** The `github.status` result; null until it arrived. */
  #status = null;
  #busy = false;
  /** The sentence of a failed action and the section it belongs to. */
  #error = null;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  set fctry(value) {
    const first = this.#fctry === null;
    this.#fctry = value;
    if (value?.styles) this.shadowRoot.adoptedStyleSheets = [value.styles, sheet];
    if (first && value) void this.#act("connection", () => this.#load());
  }

  get fctry() {
    return this.#fctry;
  }

  async #load() {
    this.#status = await this.#fctry.rpc("github.status", {});
  }

  /** Runs one action with the controls disabled; a failure shows in `section`. */
  async #act(section, work) {
    this.#busy = true;
    this.#error = null;
    this.#render();
    try {
      await work();
    } catch (error) {
      this.#error = { section, text: error instanceof Error ? error.message : String(error) };
    }
    this.#busy = false;
    this.#render();
  }

  async #sync() {
    await this.#fctry.rpc("github.sync", {});
    await this.#load();
  }

  #connect(token) {
    return this.#act("connection", async () => {
      const { error, ...status } = await this.#fctry.rpc("github.connect", { token });
      this.#status = status;
      if (error !== null) throw new Error(error);
      await this.#sync();
    });
  }

  #configure(patch, section = "intake") {
    return this.#act(section, async () => {
      this.#status = await this.#fctry.rpc("github.configure", patch);
    });
  }

  #alert(section) {
    return this.#error?.section === section
      ? el("p", { className: "error", role: "alert", textContent: this.#error.text })
      : null;
  }

  #connection(status) {
    if (status.connected) {
      return el(
        "section",
        {},
        el("h2", { textContent: "Connection" }),
        el(
          "dl",
          { className: "kv" },
          el(
            "div",
            {},
            el("dt", { textContent: "Account" }),
            el("dd", { textContent: `@${status.login}` }),
          ),
        ),
        el("p", {
          className: "meta",
          textContent:
            "The token is saved in fctry's database on this machine and sent to api.github.com only.",
        }),
        this.#alert("connection"),
        el("button", {
          className: "button start",
          "data-variant": "text",
          type: "button",
          disabled: this.#busy,
          textContent: "Disconnect",
          onclick: () =>
            this.#act("connection", async () => {
              this.#status = await this.#fctry.rpc("github.disconnect", {});
            }),
        }),
      );
    }
    const input = el("input", {
      id: "token",
      className: "control mono",
      type: "password",
      autocomplete: "off",
      spellcheck: false,
      required: true,
      disabled: this.#busy,
      "aria-describedby": "token-hint",
    });
    return el(
      "section",
      {},
      el("h2", { textContent: "Connection" }),
      el(
        "form",
        {
          className: "field",
          onsubmit: (event) => {
            event.preventDefault();
            void this.#connect(input.value);
          },
        },
        el("label", { className: "label", htmlFor: "token", textContent: "Personal access token" }),
        input,
        el("p", {
          id: "token-hint",
          className: "meta",
          textContent:
            "Fine-grained token: the repository permissions Pull requests, Checks, Commit statuses and Contents, each read-only. Classic token: the repo scope. The token is saved in fctry's database on this machine.",
        }),
        this.#alert("connection"),
        el("button", {
          className: "button start",
          type: "submit",
          disabled: this.#busy,
          textContent: "Connect",
        }),
      ),
    );
  }

  #check(id, label, hint, checked, section = "intake") {
    return el(
      "div",
      { className: "check" },
      el("input", {
        id,
        type: "checkbox",
        checked,
        disabled: this.#busy,
        "aria-describedby": `${id}-hint`,
        onchange: (event) => void this.#configure({ [id]: event.currentTarget.checked }, section),
      }),
      el("label", { htmlFor: id, textContent: label }),
      el("p", { id: `${id}-hint`, className: "meta", textContent: hint }),
    );
  }

  #intake({ settings }) {
    return el(
      "section",
      {},
      el("h2", { textContent: "What comes in" }),
      this.#check(
        "reviews",
        "Pull requests that wait for your review",
        "Each becomes a Review task. Drafts and requests to a team are left out.",
        settings.reviews,
      ),
      this.#check(
        "dependabot",
        "Dependabot pull requests",
        "Each becomes a Maintain task whose card shows the CI steps, merge conflicts and how far it is behind its base.",
        settings.dependabot,
      ),
      el(
        "div",
        { className: "field" },
        el("label", {
          className: "label",
          htmlFor: "interval",
          textContent: "Minutes between syncs",
        }),
        el("input", {
          id: "interval",
          className: "control short",
          type: "number",
          min: "0",
          max: "1440",
          step: "1",
          value: String(settings.intervalMinutes),
          disabled: this.#busy,
          "aria-describedby": "interval-hint",
          onchange: (event) => {
            const minutes = event.currentTarget.valueAsNumber;
            if (Number.isInteger(minutes)) void this.#configure({ intervalMinutes: minutes });
          },
        }),
        el("p", {
          id: "interval-hint",
          className: "meta",
          textContent: "0 turns the automatic sync off.",
        }),
      ),
      this.#alert("intake"),
    );
  }

  #writing({ settings }) {
    const methods = { squash: "Squash", merge: "Merge commit", rebase: "Rebase" };
    return el(
      "section",
      {},
      el("h2", { textContent: "Approve and merge" }),
      this.#check(
        "merge",
        "Approve and merge Maintain pull requests from fctry",
        "Off: fctry only reads from GitHub. On: Maintain cards offer Approve and merge via API. It asks first, and it is refused while the pull request has merge conflicts or its CI is failing or still running. The token then needs write access: the repository permissions Pull requests and Contents (fine-grained) or the repo scope (classic).",
        settings.merge,
        "writing",
      ),
      settings.merge
        ? el(
            "div",
            { className: "field" },
            el("label", {
              className: "label",
              htmlFor: "merge-method",
              textContent: "Merge method",
            }),
            el(
              "span",
              { className: "select" },
              el(
                "select",
                {
                  id: "merge-method",
                  className: "control",
                  disabled: this.#busy,
                  onchange: (event) =>
                    void this.#configure({ mergeMethod: event.currentTarget.value }, "writing"),
                },
                ...Object.entries(methods).map(([value, textContent]) =>
                  el("option", { value, textContent, selected: value === settings.mergeMethod }),
                ),
              ),
            ),
          )
        : null,
      this.#alert("writing"),
    );
  }

  #project(project, synced) {
    const created = synced?.created ?? [];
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
      synced?.error == null ? null : el("p", { className: "error", textContent: synced.error }),
      created.length === 0
        ? null
        : el(
            "div",
            { className: "row" },
            el("span", { className: "meta", textContent: "New in the last sync:" }),
            ...created.map((task) =>
              el("button", {
                className: "button",
                "data-variant": "text",
                type: "button",
                textContent: `${task.id} ${task.title}`,
                onclick: () => this.#fctry.navigate(`/${task.kind}/${task.id}`),
              }),
            ),
          ),
    );
  }

  #projects({ connected, projects, lastSync }) {
    const synced = new Map((lastSync?.projects ?? []).map((entry) => [entry.project, entry]));
    const created = [...synced.values()].reduce((sum, entry) => sum + entry.created.length, 0);
    return el(
      "section",
      {},
      el("h2", { textContent: "Projects" }),
      projects.length === 0
        ? el("p", {
            className: "meta",
            textContent: 'No project yet. Add one with "fctry project add <path>".',
          })
        : el(
            "ul",
            { className: "projects" },
            ...projects.map((project) => this.#project(project, synced.get(project.id))),
          ),
      lastSync?.error == null ? null : el("p", { className: "error", textContent: lastSync.error }),
      this.#alert("sync"),
      el(
        "div",
        { className: "row" },
        el("button", {
          className: "button",
          type: "button",
          disabled: this.#busy || !connected,
          textContent: "Sync now",
          onclick: () => this.#act("sync", () => this.#sync()),
        }),
        el("span", {
          className: "meta",
          role: "status",
          textContent: this.#busy
            ? "Working."
            : lastSync === null
              ? "Never synced."
              : `Last sync ${new Date(lastSync.at).toLocaleString()}: ${plural(created, "new task")}.`,
        }),
      ),
    );
  }

  #render() {
    const status = this.#status;
    this.shadowRoot.replaceChildren(
      ...(status === null
        ? [this.#alert("connection")].filter((node) => node !== null)
        : [
            this.#connection(status),
            this.#intake(status),
            this.#writing(status),
            this.#projects(status),
          ]),
    );
  }
}

if (customElements.get(TAG) === undefined) customElements.define(TAG, Settings);
