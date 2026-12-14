import {
  BUILTIN_GUARD_FNS,
  DEFAULT_REVIEW_ROUNDS,
  FctryError,
  PLUGIN_COMMAND_PATTERN,
  PLUGIN_GUARD_TIMEOUT_MS,
  definitions,
  formatRef,
  isBuiltinGuard,
  pluginEnabledSeqKey,
  resolveProcess,
} from "@fctry/core";
import type {
  BuiltinGuard,
  GuardContext,
  GuardFn,
  GuardResult,
  Process,
  ProcessInfo,
  ProcessPatch,
} from "@fctry/core";
import type {
  BriefNoteRegistry,
  CommandRegistry,
  GateCheckRegistry,
  GuardRegistry,
  ProcessRegistry,
  RegisteredCommand,
  RegisteredBriefNote,
  RegisteredGateCheck,
  Store,
} from "./types.ts";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface RegisteredGuard {
  fn: GuardFn;
  pluginId: string | null;
}

/** Runs a plugin guard: a throw or a run over 5 s fails closed with `Guard <id> failed: <message>`. */
async function runPluginGuard(id: string, fn: GuardFn, ctx: GuardContext): Promise<GuardResult> {
  const { promise: timeout, resolve } = Promise.withResolvers<GuardResult>();
  const timer = setTimeout(() => {
    resolve({
      ok: false,
      reason: `Guard ${id} failed: no answer within ${String(PLUGIN_GUARD_TIMEOUT_MS / 1000)} s`,
    });
  }, PLUGIN_GUARD_TIMEOUT_MS);
  try {
    return await Promise.race([Promise.resolve().then(() => fn(ctx)), timeout]);
  } catch (error) {
    return { ok: false, reason: `Guard ${id} failed: ${errorMessage(error)}` };
  } finally {
    clearTimeout(timer);
  }
}

export function createGuardRegistry(): GuardRegistry {
  const guards = new Map<string, RegisteredGuard>();
  for (const [id, fn] of Object.entries(BUILTIN_GUARD_FNS)) guards.set(id, { fn, pluginId: null });
  return {
    register(id, fn, pluginId) {
      guards.set(id, { fn, pluginId: pluginId ?? null });
    },
    has: (id) => guards.has(id),
    async evaluate(ids, ctx) {
      const reasons: string[] = [];
      for (const id of ids) {
        const guard = guards.get(id);
        let result: GuardResult;
        if (guard === undefined) result = { ok: false, reason: `Unknown guard ${id}.` };
        else if (guard.pluginId === null && isBuiltinGuard(id)) {
          result = BUILTIN_GUARD_FNS[id as BuiltinGuard](ctx);
        } else result = await runPluginGuard(id, guard.fn, ctx);
        if (!result.ok) reasons.push(result.reason);
      }
      return { ok: reasons.length === 0, reasons };
    },
    removePlugin(pluginId) {
      for (const [id, guard] of guards) if (guard.pluginId === pluginId) guards.delete(id);
    },
  };
}

function withReviewRounds(process: Process, rounds: number): Process {
  const maxFixRounds = rounds - 1;
  if (maxFixRounds === process.limits.maxFixRounds) return process;
  return { ...process, limits: { ...process.limits, maxFixRounds } };
}

interface ProcessEntry {
  info: ProcessInfo;
  /** Registration order, so `list` is stable. */
  seq: number;
}

interface PatchEntry {
  pluginId: string;
  projectId: string | null;
  patch: ProcessPatch;
}

/**
 * Processes of every plugin and the patches of enabled plugins. A patch applies in the order its
 * plugin was enabled (`plugin:<id>:enabled-seq` in `meta`); a refused patch puts its plugin in
 * state `error`.
 */
export function createProcessRegistry(store: Store, guards: GuardRegistry): ProcessRegistry {
  const processes = new Map<string, ProcessEntry>();
  let patches: PatchEntry[] = [];
  let seq = 0;

  const visible = (info: ProcessInfo, projectId: string | undefined) =>
    info.projectId === null || info.projectId === projectId;

  function enableSeq(pluginId: string): number {
    const value = store.meta.get(pluginEnabledSeqKey(pluginId));
    return value === null ? Number.MAX_SAFE_INTEGER : Number(value);
  }

  function markError(pluginId: string, problems: string[]): void {
    const record = store.plugins.get(pluginId);
    const message = problems.join("; ");
    if (record !== null && (record.state !== "error" || record.error !== message)) {
      store.plugins.update(pluginId, { state: "error", error: message });
    }
  }

  return {
    defaultReviewRounds: DEFAULT_REVIEW_ROUNDS,
    effective(project, processRef) {
      const projectId = typeof project === "string" ? project : project.id;
      const entry = processes.get(processRef);
      if (entry === undefined || !visible(entry.info, projectId)) {
        throw new FctryError("not_found", `Process ${processRef} not found`);
      }
      const applicable = patches
        .filter(
          (candidate) =>
            candidate.patch.process === processRef &&
            (candidate.projectId === null || candidate.projectId === projectId),
        )
        .map((candidate, index) => ({ candidate, index }))
        .sort(
          (a, b) =>
            enableSeq(a.candidate.pluginId) - enableSeq(b.candidate.pluginId) || a.index - b.index,
        )
        .map(({ candidate }) => ({ pluginId: candidate.pluginId, patch: candidate.patch }));
      // Process patches can specialize the global default. An explicit project choice wins.
      const reviewLoop = processRef === "core/build" || processRef === "core/fix";
      let process = entry.info.process;
      if (reviewLoop) process = withReviewRounds(process, this.defaultReviewRounds);
      if (applicable.length > 0) {
        const resolved = resolveProcess(processRef, process, applicable, (id) => guards.has(id));
        for (const error of resolved.errors) markError(error.pluginId, error.problems);
        process = resolved.process;
      }
      if (!reviewLoop) return process;
      const owner = typeof project === "string" ? store.projects.get(project) : project;
      const rounds = owner?.settings.reviewRounds;
      return rounds === undefined ? process : withReviewRounds(process, rounds);
    },
    list(projectId) {
      return [...processes.values()]
        .filter((entry) => visible(entry.info, projectId))
        .sort((a, b) => a.seq - b.seq)
        .map((entry) => entry.info);
    },
    add(pluginId, process: Process, projectId) {
      const ref = formatRef(pluginId, process.id);
      const scope = projectId ?? null;
      const clash = [...processes.values()].find(
        ({ info }) =>
          info.ref !== ref &&
          info.process.idPrefix === process.idPrefix &&
          (info.projectId === null || scope === null || info.projectId === scope),
      );
      if (clash !== undefined) {
        throw new FctryError(
          "conflict",
          `Process ${ref} uses the id prefix ${process.idPrefix}, which ${clash.info.ref} already uses`,
        );
      }
      const existing = processes.get(ref);
      processes.set(ref, {
        info: { ref, pluginId, projectId: scope, process },
        seq: existing?.seq ?? ++seq,
      });
    },
    setPatches(pluginId, next, projectId) {
      patches = [
        ...patches.filter((entry) => entry.pluginId !== pluginId),
        ...next.map((patch) => ({ pluginId, projectId: projectId ?? null, patch })),
      ];
    },
    removePlugin(pluginId) {
      for (const [ref, entry] of processes) {
        if (entry.info.pluginId === pluginId) processes.delete(ref);
      }
      patches = patches.filter((entry) => entry.pluginId !== pluginId);
    },
  };
}

export function createGateCheckRegistry(): GateCheckRegistry {
  let checks: RegisteredGateCheck[] = [];
  return {
    register(check) {
      checks = [...checks.filter((existing) => existing.id !== check.id), check];
    },
    list(projectId) {
      const applies = checks.filter(
        (check) => check.projectId === null || check.projectId === projectId,
      );
      return [
        ...applies.filter((check) => check.kind === "command"),
        ...applies.filter((check) => check.kind === "function"),
      ];
    },
    removePlugin(pluginId) {
      checks = checks.filter((check) => check.pluginId !== pluginId);
    },
  };
}

export function createBriefNoteRegistry(): BriefNoteRegistry {
  let notes: RegisteredBriefNote[] = [];
  return {
    register(note) {
      notes = [...notes, note];
    },
    list(projectId) {
      return notes.filter((note) => note.projectId === null || note.projectId === projectId);
    },
    removePlugin(pluginId) {
      notes = notes.filter((note) => note.pluginId !== pluginId);
    },
  };
}

/** Plugin commands; `onListenerError` receives what an `onChange` listener throws. */
export function createCommandRegistry(onListenerError: (error: unknown) => void): CommandRegistry {
  const commands = new Map<string, RegisteredCommand>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        onListenerError(error);
      }
    }
  };
  return {
    register(command) {
      const name = command.definition.name;
      const match = PLUGIN_COMMAND_PATTERN.exec(name);
      if (match?.[1] !== command.pluginId) {
        throw new FctryError(
          "plugin_error",
          `Command ${name} must be named ${command.pluginId}.<verb>`,
        );
      }
      if (Object.hasOwn(definitions, name)) {
        throw new FctryError("plugin_error", `Command ${name} is a built-in command`);
      }
      commands.set(name, command);
      changed();
    },
    get: (name) => commands.get(name) ?? null,
    list: () => [...commands.values()],
    remove(pluginId, name) {
      if (commands.get(name)?.pluginId !== pluginId) return;
      commands.delete(name);
      changed();
    },
    removePlugin(pluginId) {
      let removed = false;
      for (const [name, command] of commands) {
        if (command.pluginId === pluginId) removed = commands.delete(name) || removed;
      }
      if (removed) changed();
    },
    onChange(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}
