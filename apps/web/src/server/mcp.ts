import { join } from "node:path";
import { definitions } from "@fctry/core";
import type { AnyCommandDefinition } from "@fctry/core";
import { readPluginEntrySkills, recordError, skillsRoot } from "@fctry/engine";
import type { Engine } from "@fctry/engine";
import { buildServer, reloadSkills } from "@fctry/mcp";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { McpHttpHandler } from "@modelcontextprotocol/server";

/** The registry plus the commands enabled plugins registered; `buildServer` keeps the `mcp: true` ones. */
function mcpDefinitions(engine: Engine): Record<string, AnyCommandDefinition> {
  const all: Record<string, AnyCommandDefinition> = { ...definitions };
  for (const command of engine.commands.list()) all[command.definition.name] = command.definition;
  return all;
}

/** The sorted names of the `mcp: true` commands plugins registered, as one comparable string. */
function pluginToolNames(engine: Engine): string {
  return engine.commands
    .list()
    .filter((command) => command.definition.mcp)
    .map((command) => command.definition.name)
    .sort()
    .join("\n");
}

/**
 * The `/mcp` endpoint: one handler for the daemon, a fresh `fctry` server per request with every
 * call invoked as actor `agent`. A rewritten skill tree reloads the catalog and tells subscribed
 * clients `resources/list_changed`, and `prompts/list_changed` when the entry skills of the
 * enabled plugins changed; a change of the plugin commands that alters the set of `mcp: true`
 * tools (a plugin loaded, disabled, removed or lost its approval) tells them
 * `tools/list_changed`. `close` drops both subscriptions and closes the handler.
 */
export async function createMcpEndpoint(engine: Engine): Promise<McpHttpHandler> {
  const root = skillsRoot(engine.home);
  const handler = createMcpHandler(async () =>
    buildServer({
      definitions: mcpDefinitions(engine),
      invoke: (name, input) => engine.invoke(name, input, "agent"),
      skillsRoot: root,
      entrySkillsDir: join(engine.corePluginDir, "skills"),
      pluginEntrySkills: await readPluginEntrySkills(engine.home),
      version: engine.version,
    }),
  );
  let announced = pluginToolNames(engine);
  const stopCommands = engine.commands.onChange(() => {
    const current = pluginToolNames(engine);
    if (current === announced) return;
    announced = current;
    handler.notify.toolsChanged();
  });
  let announcedPrompts = (await readPluginEntrySkills(engine.home)).join("\n");
  const stopSkills = engine.skills.onChange(() => {
    const failed = (error: unknown) => {
      recordError(engine, "daemon", error);
    };
    reloadSkills(root).then((changes) => {
      if (changes.listChanged) handler.notify.resourcesChanged();
    }, failed);
    readPluginEntrySkills(engine.home).then((ids) => {
      const current = ids.join("\n");
      if (current === announcedPrompts) return;
      announcedPrompts = current;
      handler.notify.promptsChanged();
    }, failed);
  });
  await engine.skills.rebuild();
  return {
    ...handler,
    close: async () => {
      stopCommands();
      stopSkills();
      await handler.close();
    },
  };
}
