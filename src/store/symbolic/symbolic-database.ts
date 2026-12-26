import type { Execution } from '../../check/execution.ts';
import type { DatabaseSchema, TableSchema } from '../../schema/database-schema.ts';
import type { BoolTerm, IntTerm, Smt } from '../../smt/smt.ts';
import { columnForm, constantForm } from '../../symbolic/linear-form.ts';
import type { AnyRow, Table } from '../table.ts';
import type { RowSweep } from './row-sweep.ts';
import type { RowFact } from './sum-lemmas.ts';
import { SymbolicTable } from './symbolic-table.ts';
import { TableState } from './table-state.ts';

/**
 * Every table of an app, in any state at all, for one run of one handler.
 * It keeps the state before the request and the state that the handler made of it.
 */
export class SymbolicDatabase {
  readonly #schema: DatabaseSchema;
  readonly #smt: Smt;
  readonly #execution: Execution;
  readonly #before: ReadonlyMap<string, TableState>;
  readonly #current: Map<string, TableState>;
  readonly #touched = new Map<string, IntTerm[]>();
  readonly #noted: IntTerm[] = [];
  #sweep: RowSweep | undefined;

  constructor(schema: DatabaseSchema, smt: Smt, execution: Execution) {
    this.#schema = schema;
    this.#smt = smt;
    this.#execution = execution;
    this.#before = new Map(schema.names().map((name) => [name, this.#anyState(name, schema.table(name))]));
    this.#current = new Map(this.#before);
  }

  /** The tables as a handler receives them. */
  tables(): Readonly<Record<string, Table<AnyRow>>> {
    return Object.fromEntries(this.#schema.names().map((name) => [name, new SymbolicTable(name, this.#schema.table(name), this.#smt, this.#execution, this)]));
  }

  before(): ReadonlyMap<string, TableState> {
    return this.#before;
  }

  after(): ReadonlyMap<string, TableState> {
    return this.#current;
  }

  state(table: string): TableState {
    const state = this.#current.get(table);
    if (!state) throw new TypeError(`the database has no table "${table}"`);
    return state;
  }

  replace(table: string, state: TableState): void {
    this.#current.set(table, state);
  }

  /** Records a row that the handler read or wrote. The lemmas about totals name these rows. */
  touch(table: string, id: IntTerm): void {
    const already = this.touched(table);
    if (already.some((each) => String(each) === String(id))) return;
    this.#touched.set(table, [...already, id]);
    this.#noted.push(id);
  }

  touched(table: string): readonly IntTerm[] {
    return this.#touched.get(table) ?? [];
  }

  /** Records an id that can name a group: a new id, or the value of a link. */
  note(id: IntTerm): void {
    this.#noted.push(id);
  }

  noted(): readonly IntTerm[] {
    return this.#noted;
  }

  sweep(sweep: RowSweep | undefined): void {
    this.#sweep = sweep;
  }

  get activeSweep(): RowSweep | undefined {
    return this.#sweep;
  }

  /** What is true of every stored row before the request: each value is one that its column holds. */
  wellFormed(): BoolTerm[] {
    const smt = this.#smt;
    return [...this.#before].map(([name, state]) => {
      const schema = this.#schema.table(name);
      const row = smt.int(smt.fresh(`stored ${name} row`));
      const held = schema.names().map((column) => schema.kind(column).accepts(smt, state.column(column).at(row)));
      return smt.forAll(row, smt.implies(state.exists.at(row), smt.and(row.ge(smt.intValue(1)), ...held)));
    });
  }

  /** The same, said only of the rows that are named. */
  wellFormedAt(rows: (table: string) => readonly IntTerm[]): BoolTerm[] {
    const smt = this.#smt;
    return [...this.#before].flatMap(([name, state]) => {
      const schema = this.#schema.table(name);
      return rows(name).map((row) => {
        const held = schema.names().map((column) => schema.kind(column).accepts(smt, state.column(column).at(row)));
        return smt.implies(state.exists.at(row), smt.and(row.ge(smt.intValue(1)), ...held));
      });
    });
  }

  /** The facts that the schema itself gives about each row: the range of each whole-number column. */
  schemaFacts(): RowFact[] {
    return this.#schema.names().flatMap((table) => {
      const schema = this.#schema.table(table);
      const ranges = schema.summable().flatMap((column) => {
        const range = schema.kind(column).range;
        if (!range) return [];
        return [columnForm('row', column).plus(constantForm(-range.min)), constantForm(range.max).minus(columnForm('row', column))];
      });
      return [constantForm(1), ...ranges].map((form) => ({ table, row: 'row', form }));
    });
  }

  #anyState(name: string, schema: TableSchema): TableState {
    const smt = this.#smt;
    const pairs = schema.groupKeys().flatMap((by) => schema.summable().map((column) => [by, column] as const));
    return new TableState(smt, schema, {
      exists: smt.boolMap(`${name} exists`),
      columns: new Map(schema.names().map((column) => [column, schema.kind(column).map(smt, `${name}.${column}`)])),
      totals: new Map(schema.summable().map((column) => [column, smt.int(`total of ${name}.${column}`)])),
      count: smt.int(`count of ${name}`),
      groupTotals: new Map(pairs.map(([by, column]) => [`${by}/${column}`, smt.intMap(`total of ${name}.${column} by ${by}`)])),
      groupCounts: new Map(schema.groupKeys().map((by) => [by, smt.intMap(`count of ${name} by ${by}`)])),
    });
  }
}
