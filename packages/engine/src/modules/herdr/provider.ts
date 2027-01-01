import { FctryError } from "@fctry/core";
import type { HerdrProvider } from "../../../../../plugins/herdr/plugin.ts";
import type { Engine } from "../../types.ts";
import { providerError } from "../agents/providers.ts";
import { hostOf } from "../plugins/index.ts";

/** Look up the current registration for each operation. A reload replaces both clients. */
export function herdrFor(engine: Engine): HerdrProvider | null {
  return hostOf(engine).agentProvider("herdr", "") as HerdrProvider | null;
}

export function requireHerdr(engine: Engine): HerdrProvider {
  const provider = herdrFor(engine);
  if (!provider) throw new FctryError("herdr_unavailable", "Enable the herdr plugin in Plugins.");
  return provider;
}

/** The packaged plugin and daemon can have different FctryError constructors. */
export function rethrow(error: unknown): never {
  throw providerError(error);
}
