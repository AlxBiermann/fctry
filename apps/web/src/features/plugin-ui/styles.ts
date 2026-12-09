/**
 * The primitive classes a plugin element adopts into its shadow root (`fctry.styles`). The token
 * custom properties (`--text`, `--surface`, `--go`, ...) inherit from the page into shadow roots,
 * so these rules follow the theme without being rebuilt.
 *
 * - `lamp`: a gate lamp; state through `data-s` (`ok`, `fail`, `skip`, `wait`, `run`), `data-green`
 *   turns an `ok` lamp green when the whole gate is green.
 * - `verdict`: the verdict bar; `data-fill="hold"` or `data-fill="go"` for the signal fills.
 * - `kv`: a `<dl>` of key and value rows (`<div><dt/><dd/></div>`).
 * - `panel`: a machine panel; an optional first child `.caption` names the command or file.
 * - `button`: the filled primary button; `data-variant="text"` is the underlined text button.
 */
export const PLUGIN_STYLES_CSS = `
:host {
  color: var(--text);
  font-family: var(--sans);
}
:focus-visible {
  outline: 3px solid currentColor;
  outline-offset: 2px;
}
.lamp {
  display: inline-block;
  flex: none;
  width: 0.78em;
  height: 0.78em;
  border: 1px solid var(--text);
  background: transparent;
  vertical-align: -0.05em;
  transition: background-color var(--lamp-ease), border-color var(--lamp-ease);
}
.lamp[data-s="ok"] { background: var(--text); }
.lamp[data-s="ok"][data-green] { border-color: var(--go); background: var(--go); }
.lamp[data-s="fail"] { border-color: var(--hold); background: var(--hold); }
.lamp[data-s="skip"] { border-style: dashed; border-color: var(--text-faint); }
.lamp[data-s="run"] { border-width: 2px; }
.panel .lamp { border-color: var(--machine-text); }
.panel .lamp[data-s="ok"] { background: var(--machine-text); }
.verdict {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.25rem 1.5rem;
  min-height: 3.5rem;
  padding: 0.85rem 1.25rem 0.9rem;
  background: var(--surface-2);
  color: var(--text);
  font-size: var(--fs-object);
  font-weight: 700;
  line-height: 1.25;
}
.verdict[data-fill="hold"] { background: var(--hold); color: var(--on-signal); }
.verdict[data-fill="go"] { background: var(--go); color: var(--on-signal); }
.kv { display: grid; gap: 0.5rem; margin: 0; }
.kv > div {
  display: grid;
  grid-template-columns: 5.5rem minmax(0, 1fr);
  gap: 1rem;
  align-items: baseline;
}
.kv dt { color: var(--text-quiet); font-size: var(--fs-meta); }
.kv dd { margin: 0; font-size: var(--fs-card); overflow-wrap: anywhere; }
.panel {
  min-width: 0;
  margin: 0;
  padding: 1rem;
  overflow-x: auto;
  background: var(--machine-bg);
  color: var(--machine-text);
  font-family: var(--mono);
  font-size: var(--fs-machine);
  font-stretch: 80%;
  font-variant-ligatures: none;
  line-height: 1.6;
  white-space: pre;
}
.panel > .caption {
  margin: -1rem -1rem 1rem;
  padding: 0.6rem 1rem;
  background: var(--machine-bar);
}
.button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--target);
  padding: 0 1.25rem;
  border: 0;
  border-radius: 0;
  background: var(--text);
  color: var(--bg);
  font: inherit;
  font-size: var(--fs-card);
  font-weight: 700;
  line-height: 1.2;
  white-space: nowrap;
  cursor: pointer;
}
.button[data-variant="text"] {
  min-height: 1.5rem;
  padding: 0.125rem 0;
  background: none;
  color: var(--text);
  text-decoration: underline 2px;
  text-underline-offset: 0.25em;
}
.button:disabled { background: var(--surface-2); color: var(--text-quiet); cursor: not-allowed; }
@media (prefers-reduced-motion: reduce) {
  .lamp { transition: none; }
}
`;

let shared: CSSStyleSheet | undefined;

/** The one constructed stylesheet every plugin element shares. */
export function pluginStyles(): CSSStyleSheet {
  if (shared === undefined) {
    shared = new CSSStyleSheet();
    shared.replaceSync(PLUGIN_STYLES_CSS);
  }
  return shared;
}
