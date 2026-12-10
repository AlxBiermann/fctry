/** Terminal colours of the logo: the mark's orange for chimney and middle window. */
const ORANGE = "\u001b[38;5;208m";
const BOLD = "\u001b[1m";
const DIM = "\u001b[2m";
const RESET = "\u001b[0m";

/**
 * The factory of the fctry mark (saw-tooth roof, chimney, three windows, a conveyor) beside the
 * wordmark. `o`, `d` and `b` mark orange, dim and bold runs; they are dropped without colour.
 */
const ART = [
  "            {o:▐█▌}",
  "  ╱│  ╱│  ╱│{o:▐█▌}",
  " ╱ │ ╱ │ ╱ │{o:▐█▌}     {b:┌─┐┌─┐┌┬┐┬─┐┬ ┬}",
  " │ {d:▒▒}  {o:██}  {d:▒▒} │     {b:├┤ │   │ ├┬┘└┬┘}",
  " ╰─◉───◉───◉──╯     {b:└  └─┘ ┴ ┴└─ ┴}",
];

const STYLES: Readonly<Record<string, string>> = { o: ORANGE, d: DIM, b: BOLD };

/** The logo as lines ending in a newline, coloured when `color` is set. */
export function logo(color: boolean): string {
  const lines = ART.map((line) =>
    line.replace(/\{([odb]):([^}]*)\}/g, (_, style: string, text: string) =>
      color ? `${STYLES[style] ?? ""}${text}${RESET}` : text,
    ),
  );
  return `\n${lines.join("\n")}\n\n`;
}
