/**
 * Gate `files` globs: `**` matches any number of path segments, `*` any run of characters
 * within a segment, `?` one character within a segment; everything else is literal.
 */
export function globToRegExp(glob: string): RegExp {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob.charAt(i);
    if (char === "*" && glob.charAt(i + 1) === "*") {
      i++;
      if (glob.charAt(i + 1) === "/") {
        i++;
        source += "(?:.*/)?";
      } else {
        source += ".*";
      }
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\/]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`);
}

/** Whether any of `files` (repo-relative, `/`-separated) matches any of `globs`. */
export function anyFileMatches(globs: readonly string[], files: readonly string[]): boolean {
  const patterns = globs.map(globToRegExp);
  return files.some((file) => patterns.some((pattern) => pattern.test(file)));
}
