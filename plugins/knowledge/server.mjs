// @ts-check
/**
 * The knowledge base. Runs inside the fctry daemon. Entries are Markdown files below `<home>/knowledge/`:
 *
 *   projects/<projectId>/[<folder>/...]<slug>.md   space `projects/<projectId>`
 *   shared/<space>/space.json                      {"title", "kind", "description"}
 *   shared/<space>/[<folder>/...]<slug>.md         space `shared/<space>`
 *
 * The files are the truth: an entry's id is its path below the root without `.md`, and a file
 * edited, added or removed by hand shows with the next command. Search runs on an in-memory
 * SQLite FTS5 index that follows the files.
 */
/** @import { PluginCommand, PluginServerApi, Project } from "@fctry/plugin-sdk" */
/** @import { Stats } from "node:fs" */
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const BODY_MAX = 100_000;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const FOLDER = /^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*){0,3}$/;
const FRONTMATTER = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;
/** The frontmatter keys this module writes, in file order; every other line is kept verbatim. */
const KEYS = ["title", "tags", "source", "created", "updated", "by"];
/** Shared space kinds in the order `knowledge.spaces` lists them. */
const SHARED_KINDS = ["user", "organisation", "project", "topic"];
const SPACE_FILE = "space.json";
const SEED = {
  me: {
    title: "About me",
    kind: "user",
    description: "Who you are, how you work and what you prefer.",
  },
  organisation: {
    title: "Organisation",
    kind: "organisation",
    description: "The company or team: products, people, conventions and tools.",
  },
};
/** The most words of a query that are searched. */
const MAX_TOKENS = 16;

/**
 * What an entry's frontmatter and place say.
 * @typedef {object} Meta
 * @property {string} id
 * @property {string} space
 * @property {string} folder
 * @property {string} title
 * @property {string[]} tags
 * @property {string | null} source
 * @property {string} created
 * @property {string} updated
 * @property {string | null} by
 */

/** @param {number} count */
const countWords = (count) => (count === 1 ? "1 entry" : `${String(count)} entries`);

/**
 * Whether a path exists, without following a symlink.
 * @param {string} path
 */
async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The names of the real directories in `dir` that do not start with a dot; none when `dir` is missing.
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
async function dirNames(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
}

/**
 * Writes through a temporary file in the same directory, so a reader never sees half a file.
 * @param {string} file
 * @param {string} text
 */
async function writeAtomic(file, text) {
  await mkdir(dirname(file), { recursive: true });
  const staging = join(dirname(file), `.${basename(file)}.tmp-${String(process.pid)}`);
  await writeFile(staging, text);
  await rename(staging, file);
}

/**
 * A frontmatter value: a JSON string when it starts with a quote, else the text as it is.
 * @param {string} value
 */
function scalar(value) {
  if (!value.startsWith('"')) return value;
  try {
    const parsed = JSON.parse(value);
    if (typeof parsed === "string") return parsed;
  } catch {
    // Not JSON: a hand-written value; the quotes are dropped below.
  }
  return value.replace(/^"|"$/g, "");
}

/**
 * `[a, b]` or `a, b` as a list.
 * @param {string} value
 */
function tagList(value) {
  const inner = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
  return inner
    .split(",")
    .map((tag) => scalar(tag.trim()).trim())
    .filter((tag) => tag !== "");
}

/**
 * A body without leading blank lines and trailing white space.
 * @param {string} text
 */
const trimBody = (text) => text.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();

/**
 * The known frontmatter fields of a file's text, its other frontmatter lines and its body.
 * @param {string} text
 */
function parseFile(text) {
  /** @type {Record<string, string | undefined>} */
  const fields = {};
  /** @type {string[]} */
  const extra = [];
  const match = FRONTMATTER.exec(text);
  if (match === null) return { fields, extra, body: trimBody(text) };
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const [, key, value] = /^([a-z]+):[ \t]*(.*)$/.exec(line) ?? [];
    if (key !== undefined && value !== undefined && KEYS.includes(key)) fields[key] = value.trim();
    else extra.push(line);
  }
  return { fields, extra, body: trimBody(text.slice(match[0].length)) };
}

/**
 * The text of an entry file: the known keys in order, the kept lines, a blank line, the body.
 * @param {Meta} meta
 * @param {string[]} extra
 * @param {string} body
 */
function fileText(meta, extra, body) {
  const lines = [
    `title: ${JSON.stringify(meta.title)}`,
    `tags: [${meta.tags.join(", ")}]`,
    ...(meta.source === null ? [] : [`source: ${JSON.stringify(meta.source)}`]),
    `created: ${meta.created}`,
    `updated: ${meta.updated}`,
    ...(meta.by === null ? [] : [`by: ${meta.by}`]),
    ...extra,
  ];
  return `---\n${lines.join("\n")}\n---\n\n${body}\n`;
}

/**
 * An ISO timestamp for a frontmatter date; `fallback` when it is missing or not a date.
 * @param {string | undefined} value
 * @param {string} fallback
 */
function isoDate(value, fallback) {
  const time = value === undefined ? Number.NaN : Date.parse(scalar(value));
  return Number.isNaN(time) ? fallback : new Date(time).toISOString();
}

/**
 * The file name of a new entry: the title in lower case with dashes, at most 60 characters.
 * @param {string} title
 */
function slugOf(title) {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replaceAll("ß", "ss")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return slug === "" ? "entry" : slug;
}

/**
 * An FTS5 snippet without its markers and line breaks, and the marked ranges in it.
 * @param {string} raw
 */
function markedSnippet(raw) {
  let snippet = "";
  /** @type {[number, number][]} */
  const marks = [];
  let start = -1;
  for (const char of raw) {
    if (char === "\u0001") start = snippet.length;
    else if (char === "\u0002") {
      if (start >= 0 && snippet.length > start) marks.push([start, snippet.length]);
      start = -1;
    } else if (/\s/.test(char)) {
      if (snippet !== "" && !snippet.endsWith(" ")) snippet += " ";
    } else snippet += char;
  }
  return { snippet: snippet.trimEnd(), marks };
}

/** @param {PluginServerApi} fctry */
export default async function register(fctry) {
  const { z } = fctry;
  const root = join(fctry.home, "knowledge");

  if (!(await exists(root))) {
    for (const [id, space] of Object.entries(SEED)) {
      await writeAtomic(
        join(root, "shared", id, SPACE_FILE),
        `${JSON.stringify(space, null, 2)}\n`,
      );
    }
    await mkdir(join(root, "projects"), { recursive: true });
  }

  const db = new DatabaseSync(":memory:");
  db.exec(
    'CREATE VIRTUAL TABLE entries USING fts5(id UNINDEXED, space UNINDEXED, title, tags, body, tokenize="unicode61 remove_diacritics 2")',
  );
  const insertRow = db.prepare(
    "INSERT INTO entries (id, space, title, tags, body) VALUES (?, ?, ?, ?, ?)",
  );
  const deleteRow = db.prepare("DELETE FROM entries WHERE rowid = ?");
  const SELECT =
    "SELECT id, snippet(entries, 4, char(1), char(2), char(8230), 24) AS snip FROM entries WHERE entries MATCH ?";
  const ORDER = " ORDER BY bm25(entries, 0, 0, 8, 4, 1) LIMIT ?";
  const searchAll = db.prepare(`${SELECT}${ORDER}`);
  const searchIn = db.prepare(`${SELECT} AND space IN (SELECT value FROM json_each(?))${ORDER}`);

  /**
   * Every entry by id; `stamp` is `<mtimeMs>:<size>` of the file.
   * @type {Map<string, { meta: Meta, file: string, stamp: string, rowid: number | bigint }>}
   */
  const entries = new Map();
  let closed = false;
  fctry.onUnload(() => {
    closed = true;
    db.close();
  });

  /** Runs `fn` after every earlier command finished, so a sync and a write never interleave. */
  /** @type {Promise<unknown>} */
  let queue = Promise.resolve();
  /**
   * @template T
   * @param {() => T | Promise<T>} fn
   * @returns {Promise<T>}
   */
  function exclusive(fn) {
    const run = async () => {
      if (closed) throw fctry.error("conflict", "The knowledge base was reloaded. Try again.");
      await sync();
      return fn();
    };
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  }

  // -------------------------------------------------------------------------------------------
  // The index
  // -------------------------------------------------------------------------------------------

  /** @param {string} id */
  function forget(id) {
    const known = entries.get(id);
    if (known === undefined) return;
    deleteRow.run(known.rowid);
    entries.delete(id);
  }

  /**
   * @param {string} id
   * @param {string} file
   * @param {Meta} meta
   * @param {string} body
   * @param {Stats} info
   */
  function remember(id, file, meta, body, info) {
    forget(id);
    const { lastInsertRowid } = insertRow.run(
      id,
      meta.space,
      meta.title,
      meta.tags.join(" "),
      body,
    );
    entries.set(id, {
      meta,
      file,
      stamp: `${String(info.mtimeMs)}:${String(info.size)}`,
      rowid: lastInsertRowid,
    });
  }

  /**
   * The parts of an id: its space (two segments), its folder and its file name.
   * @param {string} id
   */
  function placeOf(id) {
    const parts = id.split("/");
    return {
      space: parts.slice(0, 2).join("/"),
      folder: parts.slice(2, -1).join("/"),
      name: parts.at(-1) ?? id,
    };
  }

  /**
   * Reads an entry file: its metadata, the frontmatter lines to keep and its body.
   * @param {string} id
   * @param {string} file
   * @param {Stats} info
   */
  async function readEntry(id, file, info) {
    const { fields, extra, body } = parseFile(await readFile(file, "utf8"));
    const { space, folder, name } = placeOf(id);
    const heading = /^#[ \t]+(.+?)[ \t#]*$/m.exec(body)?.[1];
    const title = fields.title === undefined ? "" : scalar(fields.title).trim();
    const modified = info.mtime.toISOString();
    const born = info.birthtimeMs > 0 ? info.birthtime.toISOString() : modified;
    const source = fields.source === undefined ? "" : scalar(fields.source).trim();
    const by = fields.by === undefined ? "" : scalar(fields.by).trim();
    /** @type {Meta} */
    const meta = {
      id,
      space,
      folder,
      title: title === "" ? (heading ?? name) : title,
      tags: fields.tags === undefined ? [] : tagList(fields.tags),
      source: source === "" ? null : source,
      created: isoDate(fields.created, born),
      updated: isoDate(fields.updated, modified),
      by: by === "" ? null : by,
    };
    return { meta, extra, body };
  }

  /**
   * Every entry file below a space directory as `[id, file]`.
   * @param {string} dir
   * @param {string} prefix
   * @param {[string, string][]} found
   * @returns {Promise<[string, string][]>}
   */
  async function entryFiles(dir, prefix, found) {
    let listed;
    try {
      listed = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      // Removed while the tree was walked: its entries are gone.
      if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return found;
      throw error;
    }
    for (const entry of listed) {
      if (entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await entryFiles(path, `${prefix}/${entry.name}`, found);
      else if (entry.isFile() && entry.name.endsWith(".md")) {
        found.push([`${prefix}/${entry.name.slice(0, -3)}`, path]);
      }
    }
    return found;
  }

  /** Makes the index equal the files: reads the changed ones, drops the vanished ones. */
  async function sync() {
    const seen = new Set();
    for (const top of ["projects", "shared"]) {
      for (const name of await dirNames(join(root, top))) {
        for (const [id, file] of await entryFiles(join(root, top, name), `${top}/${name}`, [])) {
          let info;
          try {
            info = await stat(file);
            if (entries.get(id)?.stamp !== `${String(info.mtimeMs)}:${String(info.size)}`) {
              const { meta, body } = await readEntry(id, file, info);
              remember(id, file, meta, body, info);
            }
          } catch (error) {
            // Removed between the listing and the read: it is gone.
            if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") continue;
            throw error;
          }
          seen.add(id);
        }
      }
    }
    for (const id of [...entries.keys()]) if (!seen.has(id)) forget(id);
  }

  // -------------------------------------------------------------------------------------------
  // Spaces
  // -------------------------------------------------------------------------------------------

  /**
   * `projects/<id>` or `shared/<id>` split in two; anything else is `invalid_input`.
   * @param {string} space
   */
  function spaceParts(space) {
    const parts = space.split("/");
    const [top, id] = parts;
    if (
      parts.length !== 2 ||
      (top !== "projects" && top !== "shared") ||
      id === undefined ||
      id === "" ||
      id.startsWith(".") ||
      id.includes("\\")
    ) {
      throw fctry.error("invalid_input", "space: expected projects/<project id> or shared/<space>");
    }
    return { top, id };
  }

  /**
   * What `shared/<id>/space.json` says; defaults for what it lacks or when it cannot be read.
   * @param {string} id
   */
  async function sharedInfo(id) {
    /** @type {{ title?: unknown, kind?: unknown, description?: unknown }} */
    let raw = {};
    try {
      const parsed = JSON.parse(await readFile(join(root, "shared", id, SPACE_FILE), "utf8"));
      if (typeof parsed === "object" && parsed !== null) raw = parsed;
    } catch {
      // A directory made by hand has no space.json; it is a topic named like the directory.
    }
    return {
      title: typeof raw.title === "string" && raw.title.trim() !== "" ? raw.title.trim() : id,
      kind: typeof raw.kind === "string" && SHARED_KINDS.includes(raw.kind) ? raw.kind : "topic",
      description: typeof raw.description === "string" ? raw.description : "",
    };
  }

  /**
   * A space's entry count, newest change and folders (each folder and its parents).
   * @param {string} space
   */
  function contents(space) {
    /** @type {Map<string, number>} */
    const folders = new Map();
    let count = 0;
    /** @type {string | null} */
    let updated = null;
    for (const { meta } of entries.values()) {
      if (meta.space !== space) continue;
      count += 1;
      if (updated === null || meta.updated > updated) updated = meta.updated;
      if (meta.folder === "") continue;
      folders.set(meta.folder, (folders.get(meta.folder) ?? 0) + 1);
      const parts = meta.folder.split("/");
      for (let depth = 1; depth < parts.length; depth += 1) {
        const parent = parts.slice(0, depth).join("/");
        if (!folders.has(parent)) folders.set(parent, 0);
      }
    }
    return {
      entries: count,
      updated,
      folders: [...folders]
        .map(([path, direct]) => ({ path, entries: direct }))
        .sort((a, b) => (a.path < b.path ? -1 : 1)),
    };
  }

  /** @param {string} id */
  async function sharedSpace(id) {
    return {
      id: `shared/${id}`,
      ...(await sharedInfo(id)),
      registered: true,
      ...contents(`shared/${id}`),
    };
  }

  async function allSpaces() {
    const projects = /** @type {Project[]} */ (await fctry.call("project.list", {}));
    const registered = new Set(projects.map((project) => project.id));
    const spaces = [...projects]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((project) => ({
        id: `projects/${project.id}`,
        kind: "repository",
        title: project.name,
        description: "",
        registered: true,
        ...contents(`projects/${project.id}`),
      }));
    for (const name of await dirNames(join(root, "projects"))) {
      if (registered.has(name)) continue;
      spaces.push({
        id: `projects/${name}`,
        kind: "repository",
        title: name,
        description: "",
        registered: false,
        ...contents(`projects/${name}`),
      });
    }
    const shared = [];
    for (const name of await dirNames(join(root, "shared"))) shared.push(await sharedSpace(name));
    shared.sort(
      (a, b) =>
        SHARED_KINDS.indexOf(a.kind) - SHARED_KINDS.indexOf(b.kind) ||
        a.title.localeCompare(b.title) ||
        (a.id < b.id ? -1 : 1),
    );
    return [...spaces, ...shared];
  }

  // -------------------------------------------------------------------------------------------
  // Entries
  // -------------------------------------------------------------------------------------------

  /**
   * The entry `id` names; an id that could leave the root is refused before it is looked up.
   * @param {string} id
   */
  function known(id) {
    const parts = id.split("/");
    const valid =
      (id.startsWith("projects/") || id.startsWith("shared/")) &&
      !id.includes("\\") &&
      parts.every((part) => part !== "" && part !== "." && part !== "..");
    if (!valid) {
      throw fctry.error(
        "invalid_input",
        "id: expected an entry id like projects/<project id>/<name>",
      );
    }
    const entry = entries.get(id);
    if (entry === undefined) {
      throw fctry.error(
        "not_found",
        `No entry ${id}. Find entries with knowledge_search or knowledge_list.`,
      );
    }
    return entry;
  }

  /**
   * Writes an entry file and puts it in the index; returns the entry as `knowledge.get` does.
   * @param {string} id
   * @param {string} file
   * @param {Meta} meta
   * @param {string[]} extra
   * @param {string} body
   */
  async function store(id, file, meta, extra, body) {
    await writeAtomic(file, fileText(meta, extra, body));
    remember(id, file, meta, body, await stat(file));
    return { ...meta, body, file };
  }

  /** @param {string | undefined} source */
  const cleanSource = (source) =>
    source === undefined || source.trim() === "" ? null : source.trim();

  /** @param {number} max */
  const text = (max) => z.string().max(max);
  const titleInput = z.string().trim().min(1).max(160);
  const bodyInput = text(BODY_MAX).refine((value) => value.trim() !== "", "must not be blank");
  const tagsInput = z
    .array(z.string().regex(SLUG, "expected a lowercase tag with dashes (a-z, 0-9, -)"))
    .max(8);
  const sourceInput = text(500);
  const slugInput = z.string().regex(SLUG, "expected a kebab-case id (a-z, 0-9, -)");
  /**
   * @param {number} max
   * @param {number} initial
   */
  const limit = (max, initial) => z.int().min(1).max(max).default(initial);

  /**
   * Registers a command whose handler runs after every earlier one (see `exclusive`).
   * @template {PluginCommand["input"]} S
   * @param {Omit<PluginCommand<S>, "handler">} def
   * @param {(input: Parameters<PluginCommand<S>["handler"]>[0], actor: string) => unknown} handler
   */
  const command = (def, handler) => {
    fctry.commands.register({
      ...def,
      handler: (input, ctx) => exclusive(() => handler(input, ctx.actor)),
    });
  };

  command(
    {
      name: "knowledge.search",
      description:
        "Search the knowledge base: what earlier tasks, the user and ingested documents recorded about a project, the user, the organisation and other topics. Search before you plan, decide or ask the user something the base may answer. project limits the search to that project's space plus every shared space, space to one space. Use two to four key words, not a sentence. Returns the best entries with a snippet; read one in full with knowledge_get.",
      input: z.strictObject({
        query: text(500),
        project: z.string().min(1).optional(),
        space: z.string().optional(),
        limit: limit(25, 8),
      }),
      mcp: true,
    },
    ({ query, project, space, limit: max }) => {
      if (project !== undefined && space !== undefined) {
        throw fctry.error("invalid_input", "Give space or project, not both.");
      }
      /** @type {string[] | null} */
      let spaces = null;
      if (space !== undefined) {
        spaceParts(space);
        spaces = [space];
      } else if (project !== undefined) {
        /** @type {Set<string>} */
        const shared = new Set();
        for (const { meta } of entries.values()) {
          if (meta.space.startsWith("shared/")) shared.add(meta.space);
        }
        spaces = [`projects/${project}`, ...shared];
      }
      const tokens = (query.normalize("NFC").match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, MAX_TOKENS);
      /**
       * @param {string} joiner
       * @returns {{ id: string, snip: string }[]}
       */
      const run = (joiner) => {
        const match = tokens.map((token) => `"${token}"*`).join(joiner);
        return /** @type {{ id: string, snip: string }[]} */ (
          spaces === null
            ? searchAll.all(match, max)
            : searchIn.all(match, JSON.stringify(spaces), max)
        );
      };
      let rows = tokens.length === 0 ? [] : run(" ");
      let matched = "all";
      if (rows.length === 0 && tokens.length >= 2) {
        rows = run(" OR ");
        if (rows.length > 0) matched = "any";
      }
      return {
        query,
        matched,
        results: rows.flatMap((row) => {
          const meta = entries.get(row.id)?.meta;
          if (meta === undefined) return [];
          return {
            id: meta.id,
            space: meta.space,
            title: meta.title,
            tags: meta.tags,
            updated: meta.updated,
            ...markedSnippet(row.snip),
          };
        }),
      };
    },
  );

  command(
    {
      name: "knowledge.get",
      description:
        "Read one knowledge base entry in full by its id, as knowledge_search and knowledge_list return it.",
      input: z.strictObject({ id: z.string() }),
      mcp: true,
    },
    async ({ id }) => {
      const { meta, file } = known(id);
      return { ...meta, body: parseFile(await readFile(file, "utf8")).body, file };
    },
  );

  command(
    {
      name: "knowledge.spaces",
      description:
        "Show how the knowledge base is structured: one space per project (projects/<project id>) and the shared spaces about the user, the organisation, projects without a repository and topics, each with its folders and entry counts. Call it before knowledge_add to pick the space and folder.",
      input: z.strictObject({}),
      mcp: true,
    },
    async () => ({ root, entries: entries.size, spaces: await allSpaces() }),
  );

  command(
    {
      name: "knowledge.list",
      description:
        "List the entries of a space or folder, newest change first, without their bodies.",
      input: z.strictObject({
        space: z.string().optional(),
        folder: z
          .string()
          .regex(FOLDER, "expected lowercase words with dashes, nested with /")
          .optional(),
        limit: limit(500, 50),
      }),
      mcp: true,
    },
    ({ space, folder, limit: max }) => {
      if (folder !== undefined && space === undefined) {
        throw fctry.error("invalid_input", "folder needs space.");
      }
      if (space !== undefined) spaceParts(space);
      const listed = [...entries.values()]
        .map((entry) => entry.meta)
        .filter(
          (meta) =>
            (space === undefined || meta.space === space) &&
            (folder === undefined ||
              meta.folder === folder ||
              meta.folder.startsWith(`${folder}/`)),
        )
        .sort((a, b) =>
          a.updated === b.updated ? (a.id < b.id ? -1 : 1) : a.updated < b.updated ? 1 : -1,
        );
      return { total: listed.length, entries: listed.slice(0, max) };
    },
  );

  command(
    {
      name: "knowledge.add",
      description:
        "Record knowledge as a new entry: a decision and its reason, a convention, how something is run or deployed, a pitfall, a fact about the user or the organisation, or a part of an ingested document. Record what a later task needs and cannot read from the code. One topic per entry, a Markdown body, a title that says what it is. Project knowledge goes in projects/<project id>, everything else in a shared space. Search first and change an existing entry with knowledge_update instead of adding a second one. For a document or a long text read skill://knowledge/ingest/SKILL.md with skill_read first.",
      input: z.strictObject({
        space: z.string(),
        title: titleInput,
        body: bodyInput,
        folder: z
          .string()
          .regex(FOLDER, "expected lowercase words with dashes, nested with /")
          .optional(),
        tags: tagsInput.optional(),
        source: sourceInput.optional(),
      }),
      mcp: true,
    },
    async ({ space, title, body, folder, tags, source }, actor) => {
      const { top, id: spaceId } = spaceParts(space);
      if (top === "projects") {
        const projects = /** @type {Project[]} */ (await fctry.call("project.list", {}));
        if (!projects.some((project) => project.id === spaceId)) {
          throw fctry.error(
            "not_found",
            `Project ${spaceId} is not registered. See knowledge_spaces for the spaces.`,
          );
        }
      } else if (!(await dirNames(join(root, "shared"))).includes(spaceId)) {
        throw fctry.error(
          "not_found",
          `Space ${space} does not exist. Create it with knowledge_space or pick one from knowledge_spaces.`,
        );
      }
      const id = [space, ...(folder === undefined ? [] : [folder]), slugOf(title)].join("/");
      const file = `${join(root, id)}.md`;
      if (await exists(file)) {
        throw fctry.error(
          "conflict",
          `An entry ${id} already exists. Change it with knowledge_update or pick another title.`,
        );
      }
      const now = new Date().toISOString();
      /** @type {Meta} */
      const meta = {
        id,
        space,
        folder: folder ?? "",
        title,
        tags: tags ?? [],
        source: cleanSource(source),
        created: now,
        updated: now,
        by: actor,
      };
      return store(id, file, meta, [], trimBody(body));
    },
  );

  command(
    {
      name: "knowledge.update",
      description:
        "Change an entry: replace its title, body, tags or source, or append text to its body. Use it when knowledge changed or an entry was wrong; never leave two entries that contradict each other.",
      input: z.strictObject({
        id: z.string(),
        title: titleInput.optional(),
        body: bodyInput.optional(),
        append: bodyInput.optional(),
        tags: tagsInput.optional(),
        source: sourceInput.optional(),
      }),
      mcp: true,
    },
    async ({ id, title, body, append, tags, source }, actor) => {
      if (body !== undefined && append !== undefined) {
        throw fctry.error("invalid_input", "Give body or append, not both.");
      }
      if ([title, body, append, tags, source].every((value) => value === undefined)) {
        throw fctry.error("invalid_input", "Nothing to change.");
      }
      const { meta, file } = known(id);
      const current = parseFile(await readFile(file, "utf8"));
      const next =
        body !== undefined
          ? trimBody(body)
          : append === undefined
            ? current.body
            : `${current.body}\n\n${trimBody(append)}`;
      if (next.length > BODY_MAX) {
        throw fctry.error(
          "invalid_input",
          `The body would exceed ${String(BODY_MAX)} characters. Split the entry.`,
        );
      }
      const changed = {
        ...meta,
        title: title ?? meta.title,
        tags: tags ?? meta.tags,
        source: source === undefined ? meta.source : cleanSource(source),
        updated: new Date().toISOString(),
        by: actor,
      };
      return store(id, file, changed, current.extra, next);
    },
  );

  command(
    {
      name: "knowledge.space",
      description:
        "Create a shared space or change its title, kind or description. Kinds: user (the person), organisation (the company or team), project (a project without a repository in fctry), topic. The spaces of fctry projects exist on their own as projects/<project id>.",
      input: z.strictObject({
        id: slugInput,
        title: titleInput.optional(),
        kind: z.enum(SHARED_KINDS).optional(),
        description: text(500).optional(),
      }),
      mcp: true,
    },
    async ({ id, title, kind, description }) => {
      const dir = join(root, "shared", id);
      const isNew = !(await exists(dir));
      if (isNew && title === undefined) {
        throw fctry.error("invalid_input", "title: a new space needs a title");
      }
      const current = isNew ? { title: id, kind: "topic", description: "" } : await sharedInfo(id);
      const next = {
        title: title ?? current.title,
        kind: kind ?? current.kind,
        description: description === undefined ? current.description : description.trim(),
      };
      await writeAtomic(join(dir, SPACE_FILE), `${JSON.stringify(next, null, 2)}\n`);
      return sharedSpace(id);
    },
  );

  command(
    {
      name: "knowledge.delete",
      description: "Delete an entry and its file.",
      input: z.strictObject({ id: z.string() }),
      human: true,
    },
    async ({ id }) => {
      const { meta, file } = known(id);
      await rm(file, { force: true });
      forget(id);
      // Directories the entry leaves empty go too, up to the space directory, which stays.
      const stop = join(root, meta.space);
      for (let dir = dirname(file); dir !== stop && dir.startsWith(stop); dir = dirname(dir)) {
        try {
          await rmdir(dir);
        } catch {
          break;
        }
      }
      return { id, deleted: true };
    },
  );

  /**
   * Whether a directory holds anything besides `space.json` and dot files: any other file, or a
   * directory whose name starts with a dot.
   * @param {string} dir
   * @returns {Promise<boolean>}
   */
  async function holdsFiles(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || (await holdsFiles(join(dir, entry.name)))) return true;
      } else if (!entry.name.startsWith(".") && entry.name !== SPACE_FILE) return true;
    }
    return false;
  }

  command(
    {
      name: "knowledge.space-remove",
      description: "Remove an empty shared space.",
      input: z.strictObject({ id: slugInput }),
      human: true,
    },
    async ({ id }) => {
      const space = `shared/${id}`;
      const dir = join(root, space);
      if (!(await dirNames(join(root, "shared"))).includes(id)) {
        throw fctry.error("not_found", `Space ${space} does not exist.`);
      }
      const { entries: count } = contents(space);
      if (count > 0) {
        throw fctry.error(
          "conflict",
          `Space ${space} has ${countWords(count)}. Delete ${count === 1 ? "it" : "them"} first.`,
        );
      }
      if (await holdsFiles(dir)) {
        throw fctry.error(
          "conflict",
          `Space ${space} holds files that are not entries. Remove ${dir} by hand.`,
        );
      }
      await rm(dir, { recursive: true, force: true });
      return { id: space, removed: true };
    },
  );

  fctry.brief.register(({ project, role }) =>
    exclusive(() => {
      let own = 0;
      let shared = 0;
      for (const { meta } of entries.values()) {
        if (meta.space === `projects/${project.id}`) own += 1;
        else if (meta.space.startsWith("shared/")) shared += 1;
      }
      const head = `A knowledge base is enabled. Space projects/${project.id} holds ${countWords(own)} about this project, the shared spaces hold ${countWords(shared)}.`;
      const search = `knowledge_search (query, project "${project.id}")`;
      if (role === "reviewer") {
        return `${head} Search it with ${search} for conventions and decisions the change must follow. How to search: skill://knowledge/lookup/SKILL.md.`;
      }
      return `${head} Before you plan or change anything, search it with ${search}. When you learn something a later task needs and cannot read from the code (a decision and its reason, a convention, how to run or deploy something, a pitfall), record it with knowledge_add in space projects/${project.id}. How to search: skill://knowledge/lookup/SKILL.md. How to record: skill://knowledge/ingest/SKILL.md.`;
    }),
  );

  await exclusive(() => undefined);
}
