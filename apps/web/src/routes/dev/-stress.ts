/** `?stress=`: how the free text of a fixture is stretched, to show where long content breaks a layout. */
export const STRESS_MODES = ["words", "token"] as const;
export type Stress = (typeof STRESS_MODES)[number];

export function stressOf(search: Record<string, unknown>): { stress?: Stress } {
  const stress = STRESS_MODES.find((mode) => mode === search.stress);
  return stress === undefined ? {} : { stress };
}

/**
 * The fields that stretch. `prose` is free text a human or an agent wrote: a long sentence and a
 * long unbroken token can both stand there. `token` is a name, a path or a ref: no spaces by
 * nature, so only a long unbroken run is realistic.
 */
const TEXT_KEYS: Readonly<Record<string, "prose" | "token">> = {
  answer: "prose",
  body: "prose",
  claim: "prose",
  description: "prose",
  detail: "prose",
  fix: "prose",
  goal: "prose",
  message: "prose",
  needsHumanReason: "prose",
  note: "prose",
  prompt: "prose",
  question: "prose",
  reason: "prose",
  summary: "prose",
  text: "prose",
  title: "prose",
  agentLabel: "token",
  author: "token",
  branch: "token",
  class: "token",
  command: "token",
  defaultBranch: "token",
  headRef: "token",
  home: "token",
  label: "token",
  name: "token",
  package: "token",
  path: "token",
  projectName: "token",
  repoPath: "token",
  skillsRoot: "token",
  url: "token",
  worktree_path: "token",
};

const WORDS =
  " and then a great deal more of it, because nobody promised that what a person or an agent writes here stays short, so it runs on well past the width of a card, a row or a column and has to wrap onto further lines without pushing anything aside";
const TOKEN = "W".repeat(160);

/** The string with the stress text in it; the start and the end stay, so prefixes and extensions hold. */
function stretch(text: string, mode: Stress): string {
  if (mode === "words") return `${text}${WORDS}`;
  const cut = Math.min(12, Math.ceil(text.length / 2));
  return `${text.slice(0, cut)}${TOKEN}${text.slice(cut)}`;
}

/**
 * A copy of a fixture with its free-text fields stretched: `words` appends a long sentence to
 * prose, `token` puts a long unbroken run into prose, names and paths. Ids, enums and dates stay.
 */
export function stressed<T>(value: T, mode: Stress | undefined, key = ""): T {
  if (mode === undefined) return value;
  if (typeof value === "string") {
    const kind = Object.hasOwn(TEXT_KEYS, key) ? TEXT_KEYS[key] : undefined;
    return (
      kind === "prose" || (kind === "token" && mode === "token") ? stretch(value, mode) : value
    ) as T;
  }
  if (Array.isArray(value)) return value.map((item: unknown) => stressed(item, mode, key)) as T;
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [name, stressed(item, mode, name)]),
    ) as T;
  }
  return value;
}
