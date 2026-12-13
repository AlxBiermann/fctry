import { agentsModule } from "./modules/agents/index.ts";
import { gateModule } from "./modules/gate/index.ts";
import { herdrModule } from "./modules/herdr/index.ts";
import { improveModule } from "./modules/improve/index.ts";
import { pluginsModule } from "./modules/plugins/index.ts";
import { releaseModule } from "./modules/release/index.ts";
import { tasksModule } from "./modules/tasks/index.ts";
import type { EngineModule } from "./types.ts";

export const modules: EngineModule[] = [
  tasksModule,
  gateModule,
  pluginsModule,
  herdrModule,
  agentsModule,
  improveModule,
  releaseModule,
];
