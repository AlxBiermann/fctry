import { gateModule } from './modules/gate/index.ts';
import { tasksModule } from './modules/tasks/index.ts';
import type { EngineModule } from './types.ts';

export const modules: EngineModule[] = [tasksModule, gateModule];
