import type { EngineModule } from "../../types.ts";
import { correctionHandlers, recordAutomatic } from "./corrections.ts";
import { errorHandlers } from "./errors.ts";
import { statsHandlers } from "./stats.ts";

/**
 * Corrections and their classes, the `core/improve` tasks proposed for recurring classes,
 * reported errors and `stats.get`. Review findings, escalations and resolve notes become
 * `unclassified` corrections as their events arrive.
 */
export const improveModule: EngineModule = {
  name: "improve",
  handlers: Object.fromEntries([...correctionHandlers, ...errorHandlers, ...statsHandlers]),
  onEvent(event, engine) {
    recordAutomatic(event, engine);
  },
};
