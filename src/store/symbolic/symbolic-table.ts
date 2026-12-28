import { executions, refuse } from '../../check/execution.ts';
import type { TableSchema } from '../../schema/database-schema.ts';
import type { IntTerm, Smt, Term } from '../../smt/smt.ts';
import { asSymbolic, assertUsable, describe, impersonate, symbolicRecord } from '../../symbolic/symbolic.ts';
import type { Scope } from '../../symbolic/symbolic.ts';
import { conditionTerm, SymbolicBoolean } from '../../symbolic/symbolic-boolean.ts';
import { SymbolicInteger } from '../../symbolic/symbolic-integer.ts';
import { StoreRejection } from '../table.ts';
import type { AnyRow } from '../table.ts';
import { RowSweep } from './row-sweep.ts';
import { SweptRows } from './swept-rows.ts';
import type { OpenDatabase, SymbolicDatabase } from './symbolic-database.ts';

type Values = Readonly<Record<string, unknown>>;

/**
 * A table of any size, for the checker.
 * It gives a handler symbolic rows and records each write as a new state of the table.
 * Where a real store would answer yes or no (does the row exist? is the value accepted?),
 * it asks the run, which takes one side now and the other side in a later run.
 * It has the methods of `Table`, and each gives its answer at once: nothing here waits.
 */
export class SymbolicTable {
  readonly #name: string;
  readonly #schema: TableSchema;
  readonly #smt: Smt;
  readonly #database: SymbolicDatabase;

  constructor(name: string, schema: TableSchema, smt: Smt, database: SymbolicDatabase) {
    this.#name = name;
    this.#schema = schema;
    this.#smt = smt;
    this.#database = database;
  }

  get(id: number): AnyRow | undefined {
    const open = this.#unswept('get()');
    const term = this.#id(id);
    if (!this.#present(open, term)) return undefined;
    if (!open.isTouched(this.#name, term)) open.activeSweep?.holdsRow(this.#name);
    // A row that is found by a value of the current row of a loop is another one in each turn too.
    return this.#row(open, term, asSymbolic(id)?.scope);
  }

  insert(values: Values): AnyRow {
    this.#writes();
    const open = this.#outsideLoop('insert()');
    const state = open.state(this.#name);
    const id = this.#smt.int(this.#smt.fresh(`new ${this.#name} id`));
    open.run.assume(this.#smt.and(this.#smt.not(state.exists.at(id)), id.ge(this.#smt.intValue(1))));
    open.replace(this.#name, state.withRow(id, this.#accepted(open, values, this.#schema.names())));
    open.note(id);
    return this.#row(open, id);
  }

  update(id: number, changes: Values): boolean {
    this.#writes();
    const open = this.#open('update()');
    if (open.activeSweep) return open.activeSweep.update(this.#name, id, changes);
    const term = this.#id(id);
    if (!this.#present(open, term)) return false;
    open.replace(this.#name, open.state(this.#name).withChanges(term, this.#accepted(open, changes, Object.keys(changes))));
    return true;
  }

  delete(id: number): boolean {
    this.#writes();
    const open = this.#outsideLoop('delete()');
    const term = this.#id(id);
    if (!this.#present(open, term)) return false;
    open.replace(this.#name, open.state(this.#name).withoutRow(term));
    return true;
  }

  where(filter: (row: AnyRow) => boolean): SweptRows {
    this.#outsideLoop('where()');
    return new SweptRows(new RowSweep(this.#smt, this.#database, this.#name, this.#schema, filter));
  }

  some(filter: (row: AnyRow) => boolean): boolean {
    const open = this.#unswept('some()');
    open.activeSweep?.holdsRow(this.#name);
    const { exists } = open.state(this.#name);
    const id = this.#smt.int(this.#smt.fresh(`some ${this.#name} row`));
    const passes = conditionTerm(this.#smt, open.run.plainly(exists.at(id), () => filter(this.#row(open, id))));
    return impersonate<boolean>(new SymbolicBoolean(this.#smt, this.#smt.exists(id, this.#smt.and(exists.at(id), passes)), undefined));
  }

  sum(column: string, group?: Values): number {
    const open = this.#totalling('sum()');
    const state = open.state(this.#name);
    if (!this.#schema.kind(column).summable) refuse(`the column "${column}" has no total: a total of decimal numbers depends on the order of the additions`);
    const chosen = this.#group(open, group);
    const total = (chosen ? state.groupTotal(chosen.by, column)?.at(chosen.key) : state.total(column)) ?? refuse(`no total for "${column}"`);
    const safe = this.#smt.intValue(Number.MAX_SAFE_INTEGER);
    // A real store refuses a total that is too large to be exact, so both cases are followed.
    if (!open.run.decide(this.#smt.and(total.le(safe), total.ge(safe.neg())))) throw new StoreRejection(`the total of "${column}" is too large to be exact`);
    return impersonate<number>(new SymbolicInteger(this.#smt, total, undefined));
  }

  /**
   * A real store always answers, and with an exact number: a database of SQLite has less than 2^48 bytes, so a table has less than 2^48 rows.
   * The tables here have no such limit, so the run assumes it. A path with more rows would be about no real request.
   */
  count(group?: Values): number {
    const open = this.#totalling('count()');
    const state = open.state(this.#name);
    const chosen = this.#group(open, group);
    const count = (chosen ? state.groupCount(chosen.by)?.at(chosen.key) : state.count) ?? refuse('no count for this group');
    open.run.assume(count.lt(this.#smt.intValue(2 ** 48)));
    return impersonate<number>(new SymbolicInteger(this.#smt, count, undefined));
  }

  /** A filter and an invariant may not write to a table. */
  #writes(): void {
    executions.write(`changes the table "${this.#name}"`);
  }

  #open(operation: string): OpenDatabase {
    return this.#database.open(`${operation} of the table "${this.#name}"`);
  }

  /** Whether the row exists. The checker follows both answers, one in each run. */
  #present(open: OpenDatabase, id: IntTerm): boolean {
    if (!open.run.inRowLoop) open.touch(this.#name, id);
    return open.run.decide(open.state(this.#name).exists.at(id));
  }

  #row(open: OpenDatabase, id: IntTerm, scope?: Scope): AnyRow {
    const state = open.state(this.#name);
    const columns = this.#schema.names().map((column) => [column, this.#schema.kind(column).symbolic(this.#smt, state.column(column).at(id), scope)] as const);
    return symbolicRecord<AnyRow>([...columns, ['id', new SymbolicInteger(this.#smt, id, scope)]]);
  }

  /** The terms of the values to write. A real store rejects a value outside its column, so both cases are followed. */
  #accepted(open: OpenDatabase, values: Values, columns: readonly string[]): Map<string, Term> {
    const terms = new Map<string, Term>();
    for (const column of columns) {
      assertUsable(values[column]);
      terms.set(column, this.#schema.kind(column).lift(this.#smt, values[column]));
    }
    const everyValueAccepted = this.#smt.and(...[...terms].map(([column, term]) => this.#schema.kind(column).accepts(this.#smt, term)));
    if (!open.run.decide(everyValueAccepted)) throw new StoreRejection('a value is outside its column');
    return terms;
  }

  #group(open: OpenDatabase, group: Values | undefined): { readonly by: string; readonly key: IntTerm } | undefined {
    const chosen = this.#schema.group(group);
    if (!chosen) return undefined;
    // The facts that tie a total to the rows are about the groups that a run names, and the group of the current row of a loop is another one for each row.
    if (asSymbolic(chosen.key)?.scope) refuse('inside a loop over rows, a total of the group of the current row is not followed');
    const key = this.#id(chosen.key);
    open.note(key);
    return { by: chosen.by, key };
  }

  #id(value: unknown): IntTerm {
    assertUsable(value);
    if (value instanceof SymbolicInteger) return value.term;
    if (typeof value === 'number' && Number.isSafeInteger(value)) return this.#smt.intValue(value);
    return refuse(`an id is a whole number, but the value is a ${describe(value)}`);
  }

  /** A loop over rows sees the table as it was before the loop, so it must not read this table again. */
  #unswept(operation: string): OpenDatabase {
    const open = this.#open(operation);
    if (open.activeSweep?.table === this.#name) refuse(`inside a loop over the rows of "${this.#name}", ${operation} on the same table is not followed`);
    return open;
  }

  /** The tables, for a total of this one. */
  #totalling(operation: string): OpenDatabase {
    const open = this.#unswept(operation);
    open.activeSweep?.asksTotal(this.#name);
    return open;
  }

  #outsideLoop(operation: string): OpenDatabase {
    const open = this.#open(operation);
    if (open.activeSweep) refuse(`inside a loop over rows, ${operation} is not followed: only the current row may change`);
    return open;
  }
}
