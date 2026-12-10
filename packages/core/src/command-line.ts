import { FctryError } from "./errors.ts";

/**
 * The words of a command line as a shell splits them, without expansions: blanks separate words,
 * `'…'` keeps its text as is, `"…"` too except that `\"` and `\\` stand for `"` and `\`, and a
 * backslash outside quotes takes the next character literally. Null when a quote is left open
 * or the line ends in a backslash.
 */
export function splitCommandLine(line: string): string[] | null {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < line.length; i++) {
    const char = line.charAt(i);
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
    } else if (quote === '"') {
      const next = line.charAt(i + 1);
      if (char === '"') quote = null;
      else if (char === "\\" && (next === '"' || next === "\\")) {
        word += next;
        i++;
      } else word += char;
    } else if (/\s/.test(char)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else {
      inWord = true;
      if (char === "'" || char === '"') quote = char;
      else if (char === "\\") {
        if (i + 1 === line.length) return null;
        word += line.charAt(i + 1);
        i++;
      } else word += char;
    }
  }
  if (quote !== null) return null;
  if (inWord) words.push(word);
  return words;
}

/** The program and arguments of a harness (`claude`, `codex --model o3`). */
export function harnessArgv(harness: string): [string, ...string[]] {
  const [program, ...args] = splitCommandLine(harness) ?? [];
  if (program === undefined || program === "") {
    throw new FctryError(
      "invalid_input",
      `Harness ${harness} is not a command. Quote it as in a shell, the program first.`,
    );
  }
  return [program, ...args];
}
