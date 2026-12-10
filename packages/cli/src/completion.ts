import type { Command } from "commander";

/** The shells `fctry completion` writes a script for. */
export const COMPLETION_SHELLS = ["bash", "zsh", "fish"] as const;
export type CompletionShell = (typeof COMPLETION_SHELLS)[number];

interface OptionSpec {
  long: string | null;
  short: string | null;
  description: string;
  takesValue: boolean;
  choices: readonly string[] | null;
}

/** A command of the program: its words after `fctry`, its subcommands and its options. */
interface CommandSpec {
  path: string;
  subcommands: { name: string; description: string }[];
  /** The choices of its arguments, like the shells of `completion`. */
  values: string[];
  options: OptionSpec[];
}

const HELP: OptionSpec = {
  long: "--help",
  short: "-h",
  description: "display help for command",
  takesValue: false,
  choices: null,
};

/** Every command of `program`, the root first (path ""). */
function commandSpecs(program: Command): CommandSpec[] {
  const specs: CommandSpec[] = [];
  const walk = (command: Command, path: string): void => {
    specs.push({
      path,
      subcommands: command.commands.map((sub) => ({
        name: sub.name(),
        description: sub.description(),
      })),
      values: command.registeredArguments.flatMap((argument) => argument.argChoices ?? []),
      options: [
        ...command.options.map((option) => ({
          long: option.long ?? null,
          short: option.short ?? null,
          description: option.description,
          takesValue: option.required || option.optional,
          choices: option.argChoices ?? null,
        })),
        HELP,
      ],
    });
    for (const sub of command.commands)
      walk(sub, path === "" ? sub.name() : `${path} ${sub.name()}`);
  };
  walk(program, "");
  return specs;
}

/** `text` as one single-quoted word for bash and zsh. */
const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

const flagsOf = (option: OptionSpec): string[] =>
  [option.long, option.short].filter((flag): flag is string => flag !== null);

/** The `case` arm that moves `cmdpath` one command deeper; shared by bash and zsh. */
function pathArms(specs: readonly CommandSpec[]): string {
  const paths = specs.filter((spec) => spec.path !== "").map((spec) => quote(spec.path));
  return paths.join("|");
}

/** The `case "$cmdpath:$prev"` arms for options that take a value. */
function valueArms(
  specs: readonly CommandSpec[],
  choices: (values: readonly string[]) => string,
  files: string,
): string[] {
  const lines: string[] = [];
  for (const spec of specs) {
    const plain: string[] = [];
    for (const option of spec.options) {
      if (!option.takesValue) continue;
      const keys = flagsOf(option).map((flag) => quote(`${spec.path}:${flag}`));
      if (option.choices === null) plain.push(...keys);
      else lines.push(`    ${keys.join("|")}) ${choices(option.choices)}; return ;;`);
    }
    if (plain.length > 0) lines.push(`    ${plain.join("|")}) ${files}; return ;;`);
  }
  return lines;
}

function bashScript(specs: readonly CommandSpec[]): string {
  const words = (values: readonly string[]): string =>
    `COMPREPLY=($(compgen -W ${quote(values.join(" "))} -- "$cur"))`;
  return [
    "# fctry completion for bash. Load it with: source <(fctry completion bash)",
    "_fctry() {",
    '  local cur="${COMP_WORDS[COMP_CWORD]}" prev="${COMP_WORDS[COMP_CWORD-1]}"',
    '  local cmdpath="" candidate i',
    "  for ((i = 1; i < COMP_CWORD; i++)); do",
    '    candidate="${cmdpath:+$cmdpath }${COMP_WORDS[i]}"',
    '    case "$candidate" in',
    `      ${pathArms(specs)}) cmdpath="$candidate" ;;`,
    "    esac",
    "  done",
    '  case "$cmdpath:$prev" in',
    ...valueArms(specs, words, "COMPREPLY=()"),
    "  esac",
    '  if [[ "$cur" == -* ]]; then',
    '    case "$cmdpath" in',
    ...specs.map((spec) => `      ${quote(spec.path)}) ${words(spec.options.flatMap(flagsOf))} ;;`),
    "    esac",
    "  else",
    '    case "$cmdpath" in',
    ...specs
      .filter((spec) => spec.subcommands.length + spec.values.length > 0)
      .map(
        (spec) =>
          `      ${quote(spec.path)}) ${words([...spec.subcommands.map((sub) => sub.name), ...spec.values])} ;;`,
      ),
    "    esac",
    "  fi",
    "}",
    "complete -o default -F _fctry fctry",
    "",
  ].join("\n");
}

function zshScript(specs: readonly CommandSpec[]): string {
  const add = (values: readonly string[]): string =>
    `compadd -- ${values.map((value) => quote(value)).join(" ")}`;
  const described = (spec: CommandSpec): string =>
    spec.subcommands
      .map((sub) => quote(`${sub.name.replaceAll(":", "\\:")}:${sub.description}`))
      .join(" ");
  const arm = (spec: CommandSpec): string =>
    spec.values.length > 0
      ? `    ${quote(spec.path)}) ${add(spec.values)}; return ;;`
      : `    ${quote(spec.path)}) commands=(${described(spec)}) ;;`;
  return [
    "#compdef fctry",
    "# fctry completion for zsh. Load it with: source <(fctry completion zsh)",
    "_fctry() {",
    '  local cmdpath="" candidate i',
    "  for ((i = 2; i < CURRENT; i++)); do",
    '    candidate="${cmdpath:+$cmdpath }${words[i]}"',
    '    case "$candidate" in',
    `      ${pathArms(specs)}) cmdpath="$candidate" ;;`,
    "    esac",
    "  done",
    '  local prev="${words[CURRENT-1]}" cur="${words[CURRENT]}"',
    '  case "$cmdpath:$prev" in',
    ...valueArms(specs, add, "_files"),
    "  esac",
    '  if [[ "$cur" == -* ]]; then',
    '    case "$cmdpath" in',
    ...specs.map((spec) => `      ${quote(spec.path)}) ${add(spec.options.flatMap(flagsOf))} ;;`),
    "    esac",
    "    return",
    "  fi",
    "  local -a commands",
    '  case "$cmdpath" in',
    ...specs.filter((spec) => spec.subcommands.length + spec.values.length > 0).map(arm),
    "  esac",
    "  if (( ${#commands} )); then _describe command commands; else _files; fi",
    "}",
    'if [[ "${zsh_eval_context[-1]}" == loadautofunc ]]; then',
    '  _fctry "$@"',
    "else",
    "  compdef _fctry fctry",
    "fi",
    "",
  ].join("\n");
}

/** `text` as one single-quoted word for fish. */
const fishQuote = (text: string): string =>
  `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

function fishScript(specs: readonly CommandSpec[]): string {
  const lines = [
    "# fctry completion for fish. Load it with: fctry completion fish | source",
    `set -g __fctry_paths ${specs
      .filter((spec) => spec.path !== "")
      .map((spec) => fishQuote(spec.path))
      .join(" ")}`,
    "function __fctry_at",
    "    set -l cmdpath ''",
    "    for word in (commandline -opc)[2..-1]",
    '        set -l candidate (string trim -- "$cmdpath $word")',
    "        if contains -- $candidate $__fctry_paths",
    "            set cmdpath $candidate",
    "        end",
    "    end",
    '    test "$cmdpath" = "$argv[1]"',
    "end",
    "complete -c fctry -f",
  ];
  for (const spec of specs) {
    const at = `-n ${fishQuote(`__fctry_at ${fishQuote(spec.path)}`)}`;
    if (spec.values.length > 0) {
      lines.push(`complete -c fctry ${at} -a ${fishQuote(spec.values.join(" "))}`);
    }
    for (const sub of spec.subcommands) {
      lines.push(
        `complete -c fctry ${at} -a ${fishQuote(sub.name)} -d ${fishQuote(sub.description)}`,
      );
    }
    for (const option of spec.options) {
      const flags = [
        option.long === null ? null : `-l ${option.long.slice(2)}`,
        option.short === null ? null : `-s ${option.short.slice(1)}`,
      ].filter((flag) => flag !== null);
      const value = !option.takesValue
        ? ""
        : option.choices === null
          ? " -r -F"
          : ` -x -a ${fishQuote(option.choices.join(" "))}`;
      lines.push(
        `complete -c fctry ${at} ${flags.join(" ")}${value} -d ${fishQuote(option.description)}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

/** The completion script of `program` for `shell`: commands, options and their choices. */
export function completionScript(program: Command, shell: CompletionShell): string {
  const specs = commandSpecs(program);
  switch (shell) {
    case "bash":
      return bashScript(specs);
    case "zsh":
      return zshScript(specs);
    case "fish":
      return fishScript(specs);
  }
}
