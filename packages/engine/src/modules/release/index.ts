import { compareVersions, fetchLatestVersion } from "@fctry/core";
import type { ReleaseStatus } from "@fctry/core";
import type { Engine, EngineModule } from "../../types.ts";
import { readConfig } from "../tasks/config.ts";
import { handle } from "../tasks/handle.ts";

/** How long an answer of the registry holds. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** How long to wait before asking again while the registry never answered. */
export const RETRY_INTERVAL_MS = 15 * 60 * 1000;

interface CheckState {
  latest: string | null;
  /** When the registry last answered, as `now()`. */
  checkedAt: number | null;
  attemptedAt: number;
  pending: Promise<void> | null;
}

/**
 * `release.status`: asks the npm registry lazily, when called, at most once per interval, or at
 * once with `force`. A failed lookup keeps the previous answer and is not recorded: being
 * offline is not an error. While `config.updateCheck` is off nothing is asked, `force` or not.
 */
export function createReleaseModule(
  fetchLatest: () => Promise<string> = fetchLatestVersion,
  now: () => number = Date.now,
): EngineModule {
  const states = new WeakMap<Engine, CheckState>();

  function stateOf(engine: Engine): CheckState {
    let state = states.get(engine);
    if (state === undefined) {
      state = { latest: null, checkedAt: null, attemptedAt: -Infinity, pending: null };
      states.set(engine, state);
    }
    return state;
  }

  return {
    name: "release",
    handlers: Object.fromEntries([
      handle("release.status", async ({ force }, { engine }): Promise<ReleaseStatus> => {
        const config = await readConfig(engine.home);
        if (!config.updateCheck) {
          return {
            current: engine.version,
            latest: null,
            updateAvailable: false,
            checkedAt: null,
            checking: false,
          };
        }
        const state = stateOf(engine);
        const interval = state.latest === null ? RETRY_INTERVAL_MS : CHECK_INTERVAL_MS;
        if (state.pending === null && (force === true || now() - state.attemptedAt >= interval)) {
          state.attemptedAt = now();
          state.pending = fetchLatest()
            .then(
              (version) => {
                state.latest = version;
                state.checkedAt = now();
              },
              () => undefined,
            )
            .finally(() => {
              state.pending = null;
            });
        }
        if (state.pending !== null) await state.pending;
        return {
          current: engine.version,
          latest: state.latest,
          updateAvailable:
            state.latest !== null && compareVersions(engine.version, state.latest) < 0,
          checkedAt: state.checkedAt === null ? null : new Date(state.checkedAt).toISOString(),
          checking: true,
        };
      }),
    ]),
  };
}

export const releaseModule = createReleaseModule();
