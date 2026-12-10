// @ts-check
// A browser ES module: the view `fctry-notify-status` of the desktop notifications. It shows how
// notifications are delivered on the daemon's machine and sends a test notification; the
// settings themselves are the form on the plugin page.
/** @import { PluginElementProps, PluginUiHost } from "@fctry/plugin-sdk" */
const TAG = "fctry-notify-status";

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
:host { display: grid; gap: 2.5rem; max-width: 44rem; }
section { display: grid; gap: 1rem; min-width: 0; }
h2, p { margin: 0; }
h2 { font-size: var(--fs-object); font-weight: 700; line-height: 1.25; }
p { font-size: var(--fs-card); }
.row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.5rem 1.5rem; }
`);

/**
 * `notify.status`.
 * @typedef {object} Status
 * @property {string} platform
 * @property {string | null} delivery
 * @property {string | null} command
 * @property {boolean} clickOpensTask
 * @property {string} summary
 * @property {string[]} sources
 * @property {string | null} quietHours
 * @property {string | null} quietHoursProblem
 * @property {{ at: string, title: string, outcome: "sent" | "quiet" | "no-delivery" } | null} last
 * @property {string | null} lastError
 */

/** The sources in the words of the settings form. */
const SOURCE_WORDS = /** @type {Record<string, string>} */ ({
  needs_human: "stopped tasks",
  blocked: "agents waiting for input",
  awaiting_human: "questions, approvals and failing CI",
  paused: "paused tasks",
});

const OUTCOME_WORDS = {
  sent: "sent",
  quiet: "dropped in quiet hours",
  "no-delivery": "not sent, no delivery tool",
};

class NotifyStatus extends HTMLElement {
  /** @type {PluginUiHost | null} */
  #fctry = null;
  /** @type {Status | null} */
  #status = null;
  #busy = false;
  /** @type {string | null} */
  #error = null;
  /** @type {string | null} */
  #tested = null;
  /** @type {(() => void) | null} */
  #off = null;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  /** @param {PluginElementProps["fctry"]} value */
  set fctry(value) {
    const first = this.#fctry === null;
    this.#fctry = value;
    /** @type {ShadowRoot} */ (this.shadowRoot).adoptedStyleSheets = [value.styles, sheet];
    if (first) {
      this.#off = value.on("error.reported", () => void this.#load());
      void this.#load();
    }
    this.#render();
  }

  get fctry() {
    return /** @type {PluginUiHost} */ (this.#fctry);
  }

  disconnectedCallback() {
    this.#off?.();
    this.#off = null;
    this.#fctry = null;
  }

  async #load() {
    try {
      this.#status = /** @type {Status} */ (await this.fctry.rpc("notify.status", {}));
      this.#error = null;
    } catch (error) {
      this.#error = this.fctry.errorText(error);
    }
    this.#render();
  }

  async #test() {
    this.#busy = true;
    this.#error = null;
    this.#tested = null;
    this.#render();
    try {
      const result = /** @type {{ delivery: string, exitCode: number }} */ (
        await this.fctry.rpc("notify.test", {})
      );
      this.#tested = `Sent through ${result.delivery} (exit status ${String(result.exitCode)}). If nothing showed, allow notifications for it in the system settings.`;
    } catch (error) {
      this.#error = this.fctry.errorText(error);
    }
    this.#busy = false;
    await this.#load();
  }

  #render() {
    const root = /** @type {ShadowRoot} */ (this.shadowRoot);
    const fctry = this.#fctry;
    if (fctry === null) return;
    const { el } = fctry;
    const status = this.#status;
    /** @param {string} key @param {Node | string} value */
    const row = (key, value) => el("div", null, el("dt", null, key), el("dd", null, value));
    const delivery =
      status === null
        ? null
        : el(
            "dl",
            { className: "kv" },
            row(
              "Delivery",
              status.command === null
                ? "None available"
                : el("span", { className: "mono" }, status.command),
            ),
            row(
              "Notifies",
              status.sources.length === 0
                ? "Nothing: every source is off"
                : status.sources.map((source) => SOURCE_WORDS[source] ?? source).join(", "),
            ),
            row("Quiet hours", status.quietHours ?? "None"),
            row(
              "Last",
              status.last === null
                ? "Nothing yet"
                : `${status.last.title}, ${OUTCOME_WORDS[status.last.outcome]} at ${new Date(status.last.at).toLocaleString()}`,
            ),
          );
    root.replaceChildren(
      el(
        "section",
        null,
        el("h2", null, "Desktop notifications"),
        status === null
          ? el("p", { className: "meta" }, "Loading…")
          : el("p", null, status.summary),
        delivery,
        status?.quietHoursProblem == null
          ? null
          : el("p", { className: "error" }, status.quietHoursProblem),
        status?.lastError == null
          ? null
          : el("p", { className: "error" }, `Last failure: ${status.lastError}`),
        el(
          "p",
          { className: "meta" },
          "Which tasks notify and the quiet hours are settings on the plugin page.",
        ),
        el(
          "div",
          { className: "row" },
          el(
            "button",
            {
              className: "button",
              type: "button",
              disabled: this.#busy || status?.delivery == null,
              onclick: () => void this.#test(),
            },
            "Send test notification",
          ),
          el(
            "button",
            {
              className: "button",
              type: "button",
              "data-variant": "text",
              onclick: () => {
                fctry.navigate("/plugins/notify");
              },
            },
            "Settings",
          ),
        ),
        this.#tested === null ? null : el("p", { className: "meta" }, this.#tested),
        this.#error === null ? null : el("p", { className: "error" }, this.#error),
      ),
    );
  }
}

if (!customElements.get(TAG)) customElements.define(TAG, NotifyStatus);
