import type { SymbolicTable } from '../store/symbolic/symbolic-table.ts';
import type { AnyRow, Table } from '../store/table.ts';

type Values = Readonly<Record<string, unknown>>;

/**
 * A symbolic table as rewritten code calls it: each answer is a promise, as a real store gives it.
 * Every method is `async` itself, so what the table throws is a rejection and never an error of the call.
 */
export class PromisedTable implements Table<AnyRow> {
  readonly #table: SymbolicTable;

  constructor(table: SymbolicTable) {
    this.#table = table;
  }

  async get(id: number): Promise<AnyRow | undefined> {
    return this.#table.get(id);
  }

  async insert(values: Values): Promise<AnyRow> {
    return this.#table.insert(values);
  }

  async update(id: number, changes: Values): Promise<boolean> {
    return this.#table.update(id, changes);
  }

  async delete(id: number): Promise<boolean> {
    return this.#table.delete(id);
  }

  /** Rewritten code reads the rows with `for…of` only. The call guard has no model for the other functions of an iterator. */
  async where(filter: (row: AnyRow) => boolean): Promise<IteratorObject<AnyRow, undefined>> {
    return this.#table.where(filter);
  }

  async some(filter: (row: AnyRow) => boolean): Promise<boolean> {
    return this.#table.some(filter);
  }

  async sum(column: string, group?: Values): Promise<number> {
    return this.#table.sum(column, group);
  }

  async count(group?: Values): Promise<number> {
    return this.#table.count(group);
  }
}
