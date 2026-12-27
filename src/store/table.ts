/** A row of any table: an id and one value for each column. */
export type AnyRow = { readonly id: number } & Readonly<Record<string, unknown>>;

/** A row before it has an id. */
export type Draft<Row> = Omit<Row, 'id'>;

/** One group of rows: the rows whose link column has this value, such as `{ customerId: 7 }`. */
export type Group<Row> = Partial<Draft<Row>>;

/**
 * The only way a handler reaches its data.
 * The same contract has two implementations: on SQLite, and symbolic for the checker.
 */
export interface Table<Row extends { readonly id: number }> {
  get(id: number): Promise<Row | undefined>;
  insert(values: Draft<Row>): Promise<Row>;
  update(id: number, changes: Partial<Draft<Row>>): Promise<boolean>;
  delete(id: number): Promise<boolean>;
  /** The rows that pass the filter, as they are now. As every iterator it can be read once: with a `for…of` loop, or with `some`, `every`, `filter` and the other functions of `Iterator`. */
  where(filter: (row: Row) => boolean): Promise<IteratorObject<Row, undefined>>;
  some(filter: (row: Row) => boolean): Promise<boolean>;
  sum(column: keyof Draft<Row> & string, group?: Group<Row>): Promise<number>;
  count(group?: Group<Row>): Promise<number>;
}

/** What an invariant sees of one table. */
export interface TableView<Row extends { readonly id: number }> {
  every(condition: (row: Row) => boolean): boolean;
  some(condition: (row: Row) => boolean): boolean;
  has(id: number): boolean;
  sum(column: keyof Draft<Row> & string, group?: Group<Row>): number;
  count(group?: Group<Row>): number;
}

/** The work of one request. It ends with all of its writes kept, or with none. */
export interface Transaction {
  readonly tables: Readonly<Record<string, Table<AnyRow>>>;
  commit(): void;
  rollback(): void;
}

/** A database with real values, as opposed to the symbolic one. */
export interface ConcreteDatabase {
  begin(): Transaction;
  view(): Readonly<Record<string, TableView<AnyRow>>>;
  /** The whole content as one text. Two databases with the same content give the same text. */
  snapshot(): string;
  restore(snapshot: string): void;
}

/** The store refused a write or a read. The request fails and its transaction is undone. */
export class StoreRejection extends Error {}
