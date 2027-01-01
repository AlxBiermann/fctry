/**
 * Keeps `plugin-sdk.d.ts` true to `@fctry/core`: what the daemon hands a plugin must satisfy the
 * SDK's types, and what a plugin hands back must satisfy the daemon's. `tsc -p packages/plugin-sdk`
 * fails when one side changes without the other.
 */
import type * as Core from "@fctry/core";
import type * as Sdk from "@fctry/plugin-sdk";

/** Compiles only when `From` is assignable to `To`. */
type Assignable<From extends To, To> = [From, To];

/**
 * zod's types reach this check twice (through core and through the SDK's own import), and the
 * two copies never compare equal, so `z` and the zod-typed `commands` are left out here.
 */
type WithoutZod<T> = Omit<T, "z" | "commands">;

// The daemon gives these to plugin code.
export type Checks = [
  Assignable<WithoutZod<Core.PluginServerApi>, WithoutZod<Sdk.PluginServerApi>>,
  Assignable<Core.GuardContext, Sdk.GuardContext>,
  Assignable<Core.GateContext, Sdk.GateContext>,
  Assignable<Core.BriefNoteContext, Sdk.BriefNoteContext>,
  Assignable<Core.PluginJobContext, Sdk.PluginJobContext>,
  Assignable<Core.PluginAgentContext, Sdk.PluginAgentContext>,
  Assignable<Core.PluginAgentStart, Sdk.PluginAgentStart>,
  Assignable<Core.PluginJob, Sdk.PluginJob>,
  Assignable<Core.FactoryEvent, Sdk.FactoryEvent>,
  Assignable<Core.Task, Sdk.Task>,
  Assignable<Core.TaskDetail, Sdk.TaskDetail>,
  Assignable<Core.Project, Sdk.Project>,
  Assignable<Core.PluginManifest, Sdk.PluginManifest>,
  Assignable<Core.PluginSetting, Sdk.PluginSetting>,
  Assignable<Core.PluginUiHost, Sdk.PluginUiHost>,
  Assignable<Core.PluginElementProps, Sdk.PluginElementProps>,
  Assignable<Core.PluginSignal, Sdk.PluginSignal>,
  // Plugin code gives these to the daemon.
  Assignable<Sdk.EventType, Core.EventType>,
  Assignable<Core.EventType, Sdk.EventType>,
  Assignable<Sdk.SignalName, Core.SignalName>,
  Assignable<Core.SignalName, Sdk.SignalName>,
  Assignable<Sdk.EventSubscription, Core.EventSubscription>,
  Assignable<Sdk.PluginAction, Core.PluginAction>,
  Assignable<Sdk.AgentRegistration, Core.AgentRegistration>,
  Assignable<Sdk.AgentHandle, Core.AgentHandle>,
  Assignable<Sdk.RuntimeEvent, Core.RuntimeEvent>,
  Assignable<Sdk.GuardResult, Core.GuardResult>,
  Assignable<Sdk.GateCheckOutcome, Core.GateCheckOutcome>,
  Assignable<Sdk.PluginSetting, Core.PluginSetting>,
  Assignable<Sdk.PluginButton, Core.PluginButton>,
  Assignable<Core.PluginButton, Sdk.PluginButton>,
  Assignable<Sdk.PluginSettingValue, Core.PluginSettingValue>,
  Assignable<Sdk.GuardFn, Core.GuardFn>,
  Assignable<Sdk.PluginJobContext["trigger"], Core.PluginJobContext["trigger"]>,
];
