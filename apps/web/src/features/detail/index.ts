export {
  actionLabel,
  actionsOf,
  callsOf,
  promptOf,
  type ActionPrompt,
  type DetailAction,
  type DetailActions,
  type DetailCall,
} from "./actions.ts";
export {
  DAEMON_FILES,
  TaskDetail,
  detailTabs,
  selectedTab,
  type TaskDetailProps,
} from "./TaskDetail.tsx";
export type { SaveSpec } from "./SpecTab.tsx";
export { TaskAgentActions } from "./TaskAgentActions.tsx";
export type { DetailTabData, FileAccess, TabRenderer, TabRenderers } from "./types.ts";
export { VERDICT_RULES, verdictOf, type DetailVerdict, type VerdictRule } from "./verdict.ts";
