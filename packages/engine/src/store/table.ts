import type { DatabaseSync, SQLInputValue, SQLOutputValue, StatementSync } from "node:sqlite";
import { FctryError } from "@fctry/core";
import type { z } from "zod";

export type Row = Record<string, SQLOutputValue>;
export type Params = Record<string, SQLInputValue>;

/** How a record field is stored: `bool` as 0/1, `json` as JSON text; null stays SQL NULL. */
export type ColumnType = "text" | "int" | "bool" | "json";

/** Record key to its column type, or to `[column, type]` when the column is not the key in snake_case. */
export type ColumnSpec = Readonly<Record<string, ColumnType | readonly [string, ColumnType]>>;

interface Column {
  key: string;
  column: string;
  type: ColumnType;
}

/** Prepared statements, prepared once per SQL text. */
export class Statements {
  readonly #db: DatabaseSync;
  readonly #cache = new Map<string, StatementSync>();

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  get(sql: string): StatementSync {
    let statement = this.#cache.get(sql);
    if (statement === undefined) {
      statement = this.#db.prepare(sql);
      this.#cache.set(sql, statement);
    }
    return statement;
  }
}

/** The current time as the store writes it: ISO 8601 UTC. */
export function now(): string {
  return new Date().toISOString();
}

function snakeCase(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

function encodeValue(column: Column, value: unknown): SQLInputValue {
  if (value === undefined || value === null) return null;
  switch (column.type) {
    case "json":
      return JSON.stringify(value);
    case "bool":
      return value === true ? 1 : 0;
    case "text":
    case "int":
      if (typeof value === "string" || typeof value === "number") return value;
      throw new TypeError(`Column ${column.column} takes a ${column.type}, got ${typeof value}`);
  }
}

function decodeValue(column: Column, value: SQLOutputValue): unknown {
  if (value === null) return null;
  switch (column.type) {
    case "json":
      return typeof value === "string" ? (JSON.parse(value) as unknown) : value;
    case "bool":
      return Number(value) !== 0;
    case "text":
    case "int":
      return value;
  }
}

/**
 * One table: maps records to rows and back. Every row read is parsed with the record's core
 * schema, so a row the schema rejects fails loudly instead of leaking out.
 */
export class Table<T> {
  readonly name: string;
  readonly #sql: Statements;
  readonly #schema: z.ZodType<T>;
  readonly #columns: readonly Column[];
  readonly #byKey: ReadonlyMap<string, Column>;
  readonly #label: string;

  constructor(
    sql: Statements,
    name: string,
    label: string,
    columns: ColumnSpec,
    schema: z.ZodType<T>,
  ) {
    this.#sql = sql;
    this.name = name;
    this.#label = label;
    this.#schema = schema;
    this.#columns = Object.entries(columns).map(([key, spec]) =>
      typeof spec === "string"
        ? { key, column: snakeCase(key), type: spec }
        : { key, column: spec[0], type: spec[1] },
    );
    this.#byKey = new Map(this.#columns.map((column) => [column.key, column]));
  }

  decode(row: Row): T {
    const record: Record<string, unknown> = {};
    for (const column of this.#columns) {
      const value = row[column.column];
      record[column.key] = value === undefined ? null : decodeValue(column, value);
    }
    return this.#schema.parse(record);
  }

  /** The columns of the keys present in `values` (or every column with `all`), as named params. */
  encode(values: object, all: boolean): Params {
    const params: Params = {};
    const source = values as Record<string, unknown>;
    for (const column of this.#columns) {
      if (!all && source[column.key] === undefined) continue;
      params[column.column] = encodeValue(column, source[column.key]);
    }
    return params;
  }

  /** The column name of a record key. */
  column(key: string): string {
    const column = this.#byKey.get(key);
    if (column === undefined) throw new TypeError(`${this.name} has no field ${key}`);
    return column.column;
  }

  one(sql: string, params: Params = {}): T | null {
    const row = this.#sql.get(sql).get(params);
    return row === undefined ? null : this.decode(row);
  }

  all(sql: string, params: Params = {}): T[] {
    return this.#sql
      .get(sql)
      .all(params)
      .map((row) => this.decode(row));
  }

  insert(values: object): T {
    const params = this.encode(values, true);
    const names = Object.keys(params);
    const sql = `INSERT INTO ${this.name} (${names.join(", ")}) VALUES (${names.map((name) => `:${name}`).join(", ")}) RETURNING *`;
    const row = this.#sql.get(sql).get(params);
    if (row === undefined) throw new Error(`INSERT INTO ${this.name} returned no row`);
    return this.decode(row);
  }

  /** Sets the present keys of `patch` on the row with primary key `id`; `not_found` when none. */
  update(id: string, patch: object): T {
    const params = this.encode(patch, false);
    const names = Object.keys(params);
    if (names.length === 0) return this.require(id);
    const sql = `UPDATE ${this.name} SET ${names.map((name) => `${name} = :${name}`).join(", ")} WHERE id = :__id RETURNING *`;
    const row = this.#sql.get(sql).get({ ...params, __id: id });
    if (row === undefined) throw this.notFound(id);
    return this.decode(row);
  }

  get(id: string): T | null {
    return this.one(`SELECT * FROM ${this.name} WHERE id = :id`, { id });
  }

  require(id: string): T {
    const record = this.get(id);
    if (record === null) throw this.notFound(id);
    return record;
  }

  notFound(id: string): FctryError {
    return new FctryError("not_found", `${this.#label} ${id} not found`);
  }
}
