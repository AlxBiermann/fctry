import { definitions, FctryError, rpcResponseSchema, settingsViewSchema } from "@fctry/core";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { buildServer } from "./build.ts";
import type { RunStdio, RunStdioOptions } from "./types.ts";

/** Runs `name` on the daemon as actor `agent`; an error body is thrown as a `FctryError`. */
async function invokeRpc(rpcUrl: string, name: string, input: unknown): Promise<unknown> {
  const response = await fetch(`${rpcUrl.replace(/\/+$/, "")}/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-fctry-actor": "agent" },
    body: JSON.stringify(input ?? {}),
  });
  const text = await response.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new FctryError(
      "internal",
      `The daemon answered ${String(response.status)} without JSON: ${text.slice(0, 200)}`,
    );
  }
  const body = rpcResponseSchema.safeParse(json);
  if (!body.success) {
    throw new FctryError(
      "internal",
      `The daemon answered ${String(response.status)} with an unknown body.`,
    );
  }
  if (!body.data.ok) {
    const { code, message, reasons } = body.data.error;
    throw new FctryError(code, message, reasons);
  }
  return body.data.result;
}

export const runStdio: RunStdio = async ({ rpcUrl }: RunStdioOptions) => {
  const settings = settingsViewSchema.parse(await invokeRpc(rpcUrl, "settings.get", {}));
  const server = await buildServer({
    definitions,
    invoke: (name, input) => invokeRpc(rpcUrl, name, input),
    skillsRoot: settings.skillsRoot,
    entrySkillsDir: settings.entrySkillsDir,
    // The stdio server carries the core registry only: no plugin tools, so no plugin prompts.
    pluginEntrySkills: [],
    version: settings.version,
  });
  await server.connect(new StdioServerTransport());
};
