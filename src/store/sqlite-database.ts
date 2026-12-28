import { DatabaseSync } from 'node:sqlite';
import type { StatementSync } from 'node:sqlite';
import type { DatabaseSchema, TableSchema } from '../schema/database-schema.ts';
import { readImage, writeImage } from './image.ts';
import type { DatabaseImage } from './image.ts';
import { StoreRejection } from './table.ts';
import type { AnyRow, ConcreteDatabase, Table, TableView, Transaction } from './table.ts';

type Values = Readonly<Record<string, unknown>>;
type Stored = number | string;

/** Reads and writes the rows of one table with SQL. The table and its view share it. */
class SqliteRows {
  readonly #sql: DatabaseSync;
  readonly #name: string;
  readonly #schema: TableSchema;
  readonly #statements = new Map<string, StatementSync>();

  constructor(sql: DatabaseSync, name: string, schema: TableSchema) {
    this.#sql = sql;
    this.#name = name;
    this.#schema = schema;
  }

  /** One statement for each text, kept as long as the database: the replay runs the same few statements thousands of times. */
  prepare(text: string): StatementSync {
    return this.#statements.getOrInsertComputed(text, () => this.#sql.prepare(text));
  }

  get(id: number): AnyRow | undefined {
    const record = this.prepare(`SELECT * FROM "${this.#name}" WHERE id = ?`).get(id);
    return record ? this.#row(record) : undefined;
  }

  all(): AnyRow[] {
    return this.prepare(`SELECT * FROM "${this.#name}" ORDER BY id`).all().map((record) => this.#row(record));
  }

  insert(values: Values): number {
    const columns = this.#schema.names();
    const statement = `INSERT INTO "${this.#name}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
    return Number(this.prepare(statement).run(...columns.map((column) => this.#schema.kind(column).store(values[column]))).lastInsertRowid);
  }

  update(id: number, changes: Values): boolean {
    const columns = Object.keys(changes);
    if (columns.length === 0) return this.get(id) !== undefined;
    const statement = `UPDATE "${this.#name}" SET ${columns.map((column) => `"${column}" = ?`).join(', ')} WHERE id = ?`;
    return Number(this.prepare(statement).run(...columns.map((column) => this.#schema.kind(column).store(changes[column])), id).changes) > 0;
  }

  delete(id: number): boolean {
    return Number(this.prepare(`DELETE FROM "${this.#name}" WHERE id = ?`).run(id).changes) > 0;
  }

  sum(column: string, group: Values | undefined): number {
    if (!this.#schema.kind(column).summable) throw new TypeError(`the column "${column}" has no total`);
    const total = Number(this.#aggregate(`exact_sum("${column}")`, group));
    if (!Number.isSafeInteger(total)) throw new StoreRejection(`the total of "${column}" is too large to be exact`);
    return total;
  }

  count(group: Values | undefined): number {
    return Number(this.#aggregate('COUNT(*)', group));
  }

  #aggregate(expression: string, group: Values | undefined): unknown {
    const chosen = this.#schema.group(group);
    const condition = chosen ? ` WHERE "${chosen.by}" = ?` : '';
    const statement = this.prepare(`SELECT ${expression} AS result FROM "${this.#name}"${condition}`);
    const record = chosen ? statement.get(this.#schema.kind(chosen.by).store(chosen.key)) : statement.get();
    return record?.['result'];
  }

  #row(record: Readonly<Record<string, unknown>>): AnyRow {
    const values = Object.fromEntries(this.#schema.names().map((column) => [column, this.#schema.kind(column).restore(stored(record[column]))]));
    return { ...values, id: Number(record['id']) };
  }
}

function stored(value: unknown): Stored {
  return typeof value === 'string' ? value : Number(value);
}

/** Every callback of the app gets the row alone, as its type says and as the checker gives it. A function of a list would also give it the place of the row and the list. */
class SqliteTable implements Table<AnyRow> {
  readonly #schema: TableSchema;
  readonly #rows: SqliteRows;
  readonly #isOpen: () => boolean;

  constructor(schema: TableSchema, rows: SqliteRows, isOpen: () => boolean) {
    this.#schema = schema;
    this.#rows = rows;
    this.#isOpen = isOpen;
  }

  async get(id: number): Promise<AnyRow | undefined> {
    this.#guard();
    return this.#rows.get(id);
  }

  async insert(values: Values): Promise<AnyRow> {
    this.#guard();
    this.#schema.check(values, 'every column');
    return { ...values, id: this.#rows.insert(values) };
  }

  async update(id: number, changes: Values): Promise<boolean> {
    this.#guard();
    if (this.#rows.get(id) === undefined) return false;
    this.#schema.check(changes, 'some columns');
    return this.#rows.update(id, changes);
  }

  async delete(id: number): Promise<boolean> {
    this.#guard();
    return this.#rows.delete(id);
  }

  async where(filter: (row: AnyRow) => boolean): Promise<IteratorObject<AnyRow, undefined>> {
    this.#guard();
    // The rows of this moment. `iterate()` of the statement would also give a row that the loop over them inserts.
    return this.#rows.all().filter((row) => filter(row)).values();
  }

  async some(filter: (row: AnyRow) => boolean): Promise<boolean> {
    this.#guard();
    return this.#rows.all().some((row) => filter(row));
  }

  async sum(column: string, group?: Values): Promise<number> {
    this.#guard();
    return this.#rows.sum(column, group);
  }

  async count(group?: Values): Promise<number> {
    this.#guard();
    return this.#rows.count(group);
  }

  #guard(): void {
    if (!this.#isOpen()) throw new StoreRejection('the transaction of this request has ended');
  }
}

class SqliteTableView implements TableView<AnyRow> {
  readonly #rows: SqliteRows;

  constructor(rows: SqliteRows) {
    this.#rows = rows;
  }

  every(condition: (row: AnyRow) => boolean): boolean {
    return this.#rows.all().every((row) => condition(row));
  }

  some(condition: (row: AnyRow) => boolean): boolean {
    return this.#rows.all().some((row) => condition(row));
  }

  has(id: number): boolean {
    return this.#rows.get(id) !== undefined;
  }

  sum(column: string, group?: Values): number {
    return this.#rows.sum(column, group);
  }

  count(group?: Values): number {
    return this.#rows.count(group);
  }
}

class SqliteTransaction implements Transaction {
  readonly tables: Readonly<Record<string, Table<AnyRow>>>;
  readonly #sql: DatabaseSync;
  #open = true;

  constructor(sql: DatabaseSync, schema: DatabaseSchema, rows: ReadonlyMap<string, SqliteRows>) {
    this.#sql = sql;
    this.tables = Object.fromEntries([...rows].map(([name, each]) => [name, new SqliteTable(schema.table(name), each, () => this.#open)]));
    sql.exec('BEGIN IMMEDIATE');
  }

  commit(): void {
    this.#open = false;
    this.#sql.exec('COMMIT');
  }

  rollback(): void {
    this.#open = false;
    this.#sql.exec('ROLLBACK');
  }
}

/** A real SQL database: SQLite, as built into Node.js. */
export class SqliteDatabase implements ConcreteDatabase {
  readonly #schema: DatabaseSchema;
  readonly #sql = new DatabaseSync(':memory:');
  readonly #rows: ReadonlyMap<string, SqliteRows>;

  constructor(schema: DatabaseSchema) {
    this.#schema = schema;
    // `SUM` of SQLite adds in 64 bits, so it throws when a sum on the way passes 2^63, also when the total is small.
    // A BigInt has no such limit. The total is given as text, because it can be too large for an integer of SQLite.
    this.#sql.aggregate('exact_sum', { start: 0n, step: (total: bigint, value) => total + BigInt(Number(value)), result: String });
    for (const name of schema.names()) {
      const table = schema.table(name);
      const columns = table.names().map((column) => `"${column}" ${table.kind(column).sqlType} NOT NULL`);
      this.#sql.exec(`CREATE TABLE "${name}" (${['id INTEGER PRIMARY KEY AUTOINCREMENT', ...columns].join(', ')})`);
    }
    this.#rows = new Map(schema.names().map((name) => [name, new SqliteRows(this.#sql, name, schema.table(name))]));
  }

  begin(): Transaction {
    return new SqliteTransaction(this.#sql, this.#schema, this.#rows);
  }

  view(): Readonly<Record<string, TableView<AnyRow>>> {
    return Object.fromEntries([...this.#rows].map(([name, rows]) => [name, new SqliteTableView(rows)]));
  }

  snapshot(): string {
    const image: DatabaseImage = Object.fromEntries(
      [...this.#rows].map(([name, rows]) => {
        const schema = this.#schema.table(name);
        const last = rows.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(name);
        const kept = rows.all().map((row) => [row.id, schema.names().map((column) => schema.kind(column).store(row[column]))] as const);
        return [name, { nextId: Number(last?.['seq'] ?? 0) + 1, rows: kept }];
      }),
    );
    return writeImage(image);
  }

  restore(snapshot: string): void {
    const image = readImage(snapshot);
    for (const [name, rows] of this.#rows) {
      const schema = this.#schema.table(name);
      const table = image[name];
      rows.prepare(`DELETE FROM "${name}"`).run();
      const columns = ['id', ...schema.names().map((column) => `"${column}"`)];
      const insert = rows.prepare(`INSERT INTO "${name}" (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
      for (const [id, values] of table?.rows ?? []) insert.run(id, ...values);
      const nextId = table?.nextId ?? 1;
      // SQLite moves the counter when a row comes with its own id, so the counter is set last.
      rows.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(name);
      if (nextId > 1) rows.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(name, nextId - 1);
    }
  }
}
