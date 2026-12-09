import { readdirSync, readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The source-relative default: `packages/engine/migrations/`, numbered `<n>-<name>.sql` files. */
export const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations/", import.meta.url));

/** The env var naming the migrations directory where the source-relative one does not exist (a bundled daemon). */
export const MIGRATIONS_DIR_ENV = "FCTRY_MIGRATIONS_DIR";

/** The migrations directory: `explicit`, else `$FCTRY_MIGRATIONS_DIR`, else `MIGRATIONS_DIR`. */
export function resolveMigrationsDir(explicit?: string): string {
  if (explicit !== undefined) return explicit;
  const fromEnv = process.env[MIGRATIONS_DIR_ENV];
  return fromEnv === undefined || fromEnv === "" ? MIGRATIONS_DIR : fromEnv;
}

const MIGRATION_FILE = /^(\d+)-[a-z0-9-]+\.sql$/;

export interface Migration {
  version: number;
  file: string;
}

/** The migrations of `dir` in order; their numbers must run 1, 2, 3 ... without a gap. */
export function listMigrations(dir: string): Migration[] {
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new Error(
      `No migrations directory at ${dir}. Set ${MIGRATIONS_DIR_ENV} to the engine's migrations directory.`,
      { cause: error },
    );
  }
  const migrations = files
    .flatMap((file) => {
      const match = MIGRATION_FILE.exec(file);
      return match?.[1] === undefined ? [] : [{ version: Number(match[1]), file: join(dir, file) }];
    })
    .sort((a, b) => a.version - b.version);
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new Error(
        `Migration ${migration.file} has number ${String(migration.version)}; expected ${String(index + 1)}`,
      );
    }
  });
  return migrations;
}

function userVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get();
  return Number(row?.user_version ?? 0);
}

/**
 * Applies every migration above `PRAGMA user_version`, each in its own transaction together with
 * the new `user_version`. Returns the versions applied (empty when the database is current).
 */
export function migrate(db: DatabaseSync, dir: string = resolveMigrationsDir()): number[] {
  const migrations = listMigrations(dir);
  const current = userVersion(db);
  const latest = migrations.at(-1)?.version ?? 0;
  if (current > latest) {
    throw new Error(
      `The database is at schema version ${String(current)}; this fctry knows up to ${String(latest)}. Update fctry.`,
    );
  }
  const applied: number[] = [];
  for (const migration of migrations) {
    if (migration.version <= current) continue;
    const sql = readFileSync(migration.file, "utf8");
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${String(migration.version)}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    applied.push(migration.version);
  }
  return applied;
}
