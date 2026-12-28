import type { Execution, OpenRun } from '../../check/execution.ts';
import type { DatabaseSchema, TableSchema } from '../../schema/database-schema.ts';
import type { BoolTerm, IntTerm, Smt } from '../../smt/smt.ts';
import { columnForm, constantForm } from '../../symbolic/linear-form.ts';
import type { RowSweep } from './row-sweep.ts';
import type { RowFact } from './sum-lemmas.ts';
import { SymbolicTable } from './symbolic-table.ts';
import { TableState } from './table-state.ts';

/**
 * The tables as a handler works on them: their states now, and the rows that it named.
 * Only `SymbolicDatabase.open` gives it, and only until the handler answers. So ask for it at each use, and never keep it.
 */
export class OpenDatabase {
  readonly run: OpenRun;
  readonly states: Map<string, TableState>;
  readonly touched = new Map<string, readonly IntTerm[]>();
  readonly noted: IntTerm[] = [];
  #sweep: RowSweep | undefined;

  constructor(run: OpenRun, states: ReadonlyMap<string, TableState>) {
    this.run = run;
    this.states = new Map(states);
  }

  state(table: string): TableState {
    const state = this.states.get(table);
    if (!state) throw new TypeError(`the database has no table "${table}"`);
    return state;
  }

  replace(table: string, state: TableState): void {
    this.states.set(table, state);
  }

  /** Records a row that the handler read or wrote. The lemmas about totals name these rows. */
  touch(table: string, id: IntTerm): void {
    if (this.isTouched(table, id)) return;
    this.touched.set(table, [...(this.touched.get(table) ?? []), id]);
    this.noted.push(id);
  }

  isTouched(table: string, id: IntTerm): boolean {
    return this.touched.get(table)?.some((each) => String(each) === String(id)) ?? false;
  }

  /** Records an id that can name a group: a new id, or the value of a link. */
  note(id: IntTerm): void {
    this.noted.push(id);
  }

  /** Starts a loop over rows, or ends it. */
  sweep(sweep: RowSweep | undefined): void {
    this.#sweep = sweep;
    this.run.hand(sweep);
  }

  get activeSweep(): RowSweep | undefined {
    return this.#sweep;
  }
}

/**
 * Every table of an app, in any state at all, for one run of one handler.
 * It keeps the state before the request and the state that the handler made of it.
 */
export class SymbolicDatabase {
  readonly #schema: DatabaseSchema;
  readonly #smt: Smt;
  readonly #execution: Execution;
  readonly #before: ReadonlyMap<string, TableState>;
  readonly #current: OpenDatabase;

  constructor(schema: DatabaseSchema, smt: Smt, execution: Execution) {
    this.#schema = schema;
    this.#smt = smt;
    this.#execution = execution;
    this.#before = new Map(schema.names().map((name) => [name, this.#anyState(name, schema.table(name))]));
    this.#current = new OpenDatabase(execution.open('the store'), this.#before);
  }

  /** The tables for the code of a handler. They answer at once: a front end that needs promises adds them. */
  tables(): Readonly<Record<string, SymbolicTable>> {
    return Object.fromEntries(this.#schema.names().map((name) => [name, new SymbolicTable(name, this.#schema.table(name), this.#smt, this)]));
  }

  before(): ReadonlyMap<string, TableState> {
    return this.#before;
  }

  after(): ReadonlyMap<string, TableState> {
    return this.#current.states;
  }

  /**
   * The tables, for the work of a handler. After the answer it throws, as `Execution.open` does.
   * @param use what the handler uses, such as `update() of the table "orders"`
   */
  open(use: string): OpenDatabase {
    this.#execution.open(use);
    return this.#current;
  }

  /** The rows that the handler read or wrote. */
  touched(table: string): readonly IntTerm[] {
    return this.#current.touched.get(table) ?? [];
  }

  /** The ids that can name a group. */
  noted(): readonly IntTerm[] {
    return this.#current.noted;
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
