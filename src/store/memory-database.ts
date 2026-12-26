import type { DatabaseSchema, TableSchema } from '../schema/database-schema.ts';
import { readImage, writeImage } from './image.ts';
import type { DatabaseImage } from './image.ts';
import { StoreRejection } from './table.ts';
import type { AnyRow, ConcreteDatabase, Table, TableView, Transaction } from './table.ts';

type Values = Readonly<Record<string, unknown>>;

/** The rows of one table, and the id that the next row gets. */
class MemoryRows {
  readonly byId = new Map<number, Values>();
  nextId = 1;

  all(): AnyRow[] {
    return [...this.byId].map(([id, values]) => ({ ...values, id }));
  }
}

/** Adds up one column over the rows of one group. Shared by the table and by its view. */
class Totals {
  readonly #schema: TableSchema;
  readonly #rows: MemoryRows;

  constructor(schema: TableSchema, rows: MemoryRows) {
    this.#schema = schema;
    this.#rows = rows;
  }

  rows(group: Values | undefined): AnyRow[] {
    const chosen = this.#schema.group(group);
    return this.#rows.all().filter((row) => chosen === undefined || row[chosen.by] === chosen.key);
  }

  sum(column: string, group: Values | undefined): number {
    if (!this.#schema.kind(column).summable) throw new TypeError(`the column "${column}" has no total`);
    const total = this.rows(group).reduce((sum, row) => sum + Number(row[column]), 0);
    if (!Number.isSafeInteger(total)) throw new StoreRejection(`the total of "${column}" is too large to be exact`);
    return total;
  }
}

class MemoryTable implements Table<AnyRow> {
  readonly #schema: TableSchema;
  readonly #rows: MemoryRows;
  readonly #totals: Totals;
  readonly #isOpen: () => boolean;

  constructor(schema: TableSchema, rows: MemoryRows, isOpen: () => boolean) {
    this.#schema = schema;
    this.#rows = rows;
    this.#totals = new Totals(schema, rows);
    this.#isOpen = isOpen;
  }

  async get(id: number): Promise<AnyRow | undefined> {
    this.#guard();
    const values = this.#rows.byId.get(id);
    return values ? { ...values, id } : undefined;
  }

  async insert(values: Values): Promise<AnyRow> {
    this.#guard();
    this.#schema.check(values, 'every column');
    const id = this.#rows.nextId;
    this.#rows.nextId += 1;
    this.#rows.byId.set(id, { ...values });
    return { ...values, id };
  }

  async update(id: number, changes: Values): Promise<boolean> {
    this.#guard();
    const values = this.#rows.byId.get(id);
    if (!values) return false;
    this.#schema.check(changes, 'some columns');
    this.#rows.byId.set(id, { ...values, ...changes });
    return true;
  }

  async delete(id: number): Promise<boolean> {
    this.#guard();
    return this.#rows.byId.delete(id);
  }

  async where(filter: (row: AnyRow) => boolean): Promise<Iterable<AnyRow>> {
    this.#guard();
    return this.#rows.all().filter(filter);
  }

  async some(filter: (row: AnyRow) => boolean): Promise<boolean> {
    this.#guard();
    return this.#rows.all().some(filter);
  }

  async sum(column: string, group?: Values): Promise<number> {
    this.#guard();
    return this.#totals.sum(column, group);
  }

  async count(group?: Values): Promise<number> {
    this.#guard();
    return this.#totals.rows(group).length;
  }

  /** A handler that runs past the end of its request must not write. */
  #guard(): void {
    if (!this.#isOpen()) throw new StoreRejection('the transaction of this request has ended');
  }
}

class MemoryTableView implements TableView<AnyRow> {
  readonly #rows: MemoryRows;
  readonly #totals: Totals;

  constructor(schema: TableSchema, rows: MemoryRows) {
    this.#rows = rows;
    this.#totals = new Totals(schema, rows);
  }

  every(condition: (row: AnyRow) => boolean): boolean {
    return this.#rows.all().every(condition);
  }

  some(condition: (row: AnyRow) => boolean): boolean {
    return this.#rows.all().some(condition);
  }

  has(id: number): boolean {
    return this.#rows.byId.has(id);
  }

  sum(column: string, group?: Values): number {
    return this.#totals.sum(column, group);
  }

  count(group?: Values): number {
    return this.#totals.rows(group).length;
  }
}

class MemoryTransaction implements Transaction {
  readonly tables: Readonly<Record<string, Table<AnyRow>>>;
  readonly #database: MemoryDatabase;
  readonly #before: string;
  #open = true;

  constructor(database: MemoryDatabase, schema: DatabaseSchema, rows: ReadonlyMap<string, MemoryRows>) {
    this.#database = database;
    this.#before = database.snapshot();
    this.tables = Object.fromEntries([...rows].map(([name, each]) => [name, new MemoryTable(schema.table(name), each, () => this.#open)]));
  }

  commit(): void {
    this.#open = false;
  }

  rollback(): void {
    this.#open = false;
    this.#database.restore(this.#before);
  }
}

/** A database held in memory. The replay uses it because it is fast to copy and to restore. */
export class MemoryDatabase implements ConcreteDatabase {
  readonly name = 'memory';
  readonly #schema: DatabaseSchema;
  readonly #rows: ReadonlyMap<string, MemoryRows>;

  constructor(schema: DatabaseSchema) {
    this.#schema = schema;
    this.#rows = new Map(schema.names().map((name) => [name, new MemoryRows()]));
  }

  begin(): Transaction {
    return new MemoryTransaction(this, this.#schema, this.#rows);
  }

  view(): Readonly<Record<string, TableView<AnyRow>>> {
    return Object.fromEntries([...this.#rows].map(([name, rows]) => [name, new MemoryTableView(this.#schema.table(name), rows)]));
  }

  snapshot(): string {
    const image: DatabaseImage = Object.fromEntries(
      [...this.#rows].map(([name, rows]) => {
        const schema = this.#schema.table(name);
        const stored = [...rows.byId].sort(([left], [right]) => left - right).map(([id, values]) => [id, schema.names().map((column) => schema.kind(column).store(values[column]))] as const);
        return [name, { nextId: rows.nextId, rows: stored }];
      }),
    );
    return writeImage(image);
  }

  restore(snapshot: string): void {
    const image = readImage(snapshot);
    for (const [name, rows] of this.#rows) {
      const schema = this.#schema.table(name);
      const table = image[name];
      rows.byId.clear();
      rows.nextId = table?.nextId ?? 1;
      for (const [id, stored] of table?.rows ?? []) {
        rows.byId.set(id, Object.fromEntries(schema.names().map((column, index) => [column, schema.kind(column).restore(stored[index] ?? 0)])));
      }
    }
  }
}
