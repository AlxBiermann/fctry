import type { AnyCommandDefinition } from "@fctry/core";
import type { McpServer } from "@modelcontextprotocol/server";

export interface BuildServerOptions {
  /**
   * The registry; one tool per definition with `mcp: true` that is not human-only, named
   * `<group>_<verb>`.
   */
  definitions: Readonly<Record<string, AnyCommandDefinition>>;
  /** Runs a command (as actor `agent` in the daemon, over `/api/rpc` for stdio). */
  invoke(name: string, input: unknown): Promise<unknown>;
  /** `<home>/run/skills`: the root of the Skills extension catalog. */
  skillsRoot: string;
  /** The directory with the seven entry skills whose bodies become the prompts. */
  entrySkillsDir: string;
  /** Ids of enabled plugins with an entry skill; each is the prompt <id> read from <skillsRoot>/<id>/<id>/SKILL.md. */
  pluginEntrySkills: readonly string[];
  version: string;
}

/** `build.ts`: the `fctry` MCP server with tools, prompts and the Skills extension attached. */
export type BuildServer = (opts: BuildServerOptions) => Promise<McpServer>;

export interface RunStdioOptions {
  /** `http://127.0.0.1:<port>/api/rpc`. */
  rpcUrl: string;
}

/** `stdio.ts`: the same server over stdio, invoking commands over HTTP. */
export type RunStdio = (opts: RunStdioOptions) => Promise<void>;
