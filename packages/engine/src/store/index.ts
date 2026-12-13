import { DatabaseSync } from "node:sqlite";
import type { Store } from "../types.ts";
import {
  createEventRepo,
  createMetaRepo,
  createProjectRepo,
  createTaskRepo,
} from "./core-repos.ts";
import { migrate, resolveMigrationsDir } from "./migrate.ts";
import {
  createCorrectionRepo,
  createDecisionRepo,
  createErrorRepo,
  createFeedbackRepo,
  createGateRunRepo,
  createHandoverRepo,
  createPluginKvRepo,
  createPluginRepo,
  createProofRepo,
  createReviewRepo,
  createSessionRepo,
} from "./record-repos.ts";
import { createAgentRunRepo } from "./agent-runs.ts";
import { createStatsReader } from "./stats.ts";
import { Statements } from "./table.ts";

export {
  MIGRATIONS_DIR,
  MIGRATIONS_DIR_ENV,
  listMigrations,
  migrate,
  resolveMigrationsDir,
} from "./migrate.ts";

export interface OpenStoreOptions {
  /** Where the numbered `.sql` migrations live; else `$FCTRY_MIGRATIONS_DIR`, else `packages/engine/migrations/`. */
  migrationsDir?: string;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}

/**
 * Opens (and migrates) the database at `file`: WAL journal, foreign keys on. The daemon is the
 * only process that writes it.
 */
export function openStore(file: string, opts: OpenStoreOptions = {}): Store {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  migrate(db, resolveMigrationsDir(opts.migrationsDir));
  const sql = new Statements(db);

  let depth = 0;
  /** One transaction; a nested call runs in a savepoint of the outer one. */
  function transaction<T>(fn: () => T): T {
    // An async function would commit before its awaited work runs: refuse it before it starts.
    if (fn.constructor.name === "AsyncFunction") {
      throw new TypeError("Store.transaction takes a synchronous function");
    }
    const outer = depth === 0;
    const savepoint = `fctry_${String(depth)}`;
    db.exec(outer ? "BEGIN IMMEDIATE" : `SAVEPOINT ${savepoint}`);
    depth += 1;
    let result: T;
    try {
      result = fn();
      if (isThenable(result)) {
        // A plain function that returned a promise: roll its synchronous part back, and keep the
        // promise's own rejection from surfacing as unhandled.
        void Promise.resolve(result).catch(() => undefined);
        throw new TypeError("Store.transaction takes a synchronous function");
      }
    } catch (error) {
      depth -= 1;
      db.exec(outer ? "ROLLBACK" : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
      throw error;
    }
    depth -= 1;
    if (!outer) {
      db.exec(`RELEASE ${savepoint}`);
      return result;
    }
    try {
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
    return result;
  }

  return {
    transaction,
    meta: createMetaRepo(sql),
    projects: createProjectRepo(sql, transaction),
    tasks: createTaskRepo(sql),
    stats: createStatsReader(sql),
    events: createEventRepo(sql),
    agentRuns: createAgentRunRepo(sql),
    sessions: createSessionRepo(sql),
    handovers: createHandoverRepo(sql),
    gateRuns: createGateRunRepo(sql),
    proofs: createProofRepo(sql),
    reviews: createReviewRepo(sql),
    feedback: createFeedbackRepo(sql),
    decisions: createDecisionRepo(sql),
    corrections: createCorrectionRepo(sql),
    errors: createErrorRepo(sql),
    plugins: createPluginRepo(sql, transaction),
    pluginKv: createPluginKvRepo(sql),
    close: () => {
      db.close();
    },
  };
}
