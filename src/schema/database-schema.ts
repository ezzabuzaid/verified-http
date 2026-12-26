import { StoreRejection } from '../store/table.ts';
import type { Table, TableView } from '../store/table.ts';
import type { ColumnKind } from './columns.ts';

export type Columns = Readonly<Record<string, ColumnKind<unknown>>>;

/** The columns of one table. */
export class TableSchema<C extends Columns = Columns> {
  readonly columns: C;

  constructor(columns: C) {
    this.columns = columns;
  }

  names(): string[] {
    return Object.keys(this.columns);
  }

  kind(column: string): ColumnKind<unknown> {
    const kind = this.columns[column];
    if (!kind) throw new TypeError(`the table has no column "${column}"`);
    return kind;
  }

  /** The columns that have a running total. */
  summable(): string[] {
    return this.names().filter((column) => this.kind(column).summable);
  }

  /** The link columns. The rows with one value of a link column form a group. */
  groupKeys(): string[] {
    return this.names().filter((column) => this.kind(column).references !== undefined);
  }

  /** What a store does before it writes: it rejects a value that the column does not hold. */
  check(values: Readonly<Record<string, unknown>>, completeness: 'every column' | 'some columns'): void {
    for (const column of completeness === 'every column' ? this.names() : Object.keys(values)) {
      if (!this.kind(column).admits(values[column])) throw new StoreRejection(`the column "${column}" does not hold the value ${String(values[column])}`);
    }
  }

  /** The link column and the value that name one group of rows. */
  group(group: Readonly<Record<string, unknown>> | undefined): { readonly by: string; readonly key: unknown } | undefined {
    const [entry, ...others] = Object.entries(group ?? {});
    if (!entry) return undefined;
    if (others.length > 0 || !this.groupKeys().includes(entry[0])) throw new TypeError(`a group is one link column with one value, such as { customerId: 7 }`);
    return { by: entry[0], key: entry[1] };
  }
}

export type RowOf<C extends Columns> = { readonly id: number } & { readonly [Name in keyof C]: C[Name]['valueType'] };
export type Tables = Readonly<Record<string, TableSchema>>;
export type TablesOf<T extends Tables> = { readonly [Name in keyof T]: Table<RowOf<T[Name]['columns']>> };
export type ViewOf<T extends Tables> = { readonly [Name in keyof T]: TableView<RowOf<T[Name]['columns']>> };

/** A statement about the data that must be true after every request. */
export type Invariant<T extends Tables> = (db: ViewOf<T>) => boolean;

/** The tables of one app. */
export class DatabaseSchema<T extends Tables = Tables> {
  readonly tables: T;

  constructor(tables: T) {
    this.tables = tables;
  }

  names(): string[] {
    return Object.keys(this.tables);
  }

  table(name: string): TableSchema {
    const table = this.tables[name];
    if (!table) throw new TypeError(`the database has no table "${name}"`);
    return table;
  }

  /** Gives each invariant the types of this database. */
  invariants<Invariants extends Readonly<Record<string, Invariant<T>>>>(invariants: Invariants): Invariants {
    return invariants;
  }
}

export function table<C extends Columns>(columns: C): TableSchema<C> {
  return new TableSchema(columns);
}

export function database<T extends Tables>(tables: T): DatabaseSchema<T> {
  return new DatabaseSchema(tables);
}
