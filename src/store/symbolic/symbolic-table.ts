import { refuse } from '../../check/execution.ts';
import type { Execution } from '../../check/execution.ts';
import type { TableSchema } from '../../schema/database-schema.ts';
import type { IntTerm, Smt, Term } from '../../smt/smt.ts';
import { assertUsable, describe, impersonate } from '../../symbolic/symbolic.ts';
import { conditionTerm, SymbolicBoolean } from '../../symbolic/symbolic-boolean.ts';
import { SymbolicInteger } from '../../symbolic/symbolic-integer.ts';
import { StoreRejection } from '../table.ts';
import type { AnyRow, Table } from '../table.ts';
import { RowSweep } from './row-sweep.ts';
import type { SymbolicDatabase } from './symbolic-database.ts';

type Values = Readonly<Record<string, unknown>>;

/**
 * A table of any size, for the checker.
 * It gives a handler symbolic rows and records each write as a new state of the table.
 * Where a real store would answer yes or no (does the row exist? is the value accepted?),
 * it asks the execution, which takes one side now and the other side in a later run.
 */
export class SymbolicTable implements Table<AnyRow> {
  readonly #name: string;
  readonly #schema: TableSchema;
  readonly #smt: Smt;
  readonly #execution: Execution;
  readonly #database: SymbolicDatabase;

  constructor(name: string, schema: TableSchema, smt: Smt, execution: Execution, database: SymbolicDatabase) {
    this.#name = name;
    this.#schema = schema;
    this.#smt = smt;
    this.#execution = execution;
    this.#database = database;
  }

  async get(id: number): Promise<AnyRow | undefined> {
    this.#notSwept('get()');
    const term = this.#id(id);
    return this.#present(term) ? this.#row(term) : undefined;
  }

  async insert(values: Values): Promise<AnyRow> {
    this.#notInLoop('insert()');
    const id = this.#smt.int(this.#smt.fresh(`new ${this.#name} id`));
    this.#execution.assume(this.#smt.and(this.#smt.not(this.#state().exists.at(id)), id.ge(this.#smt.intValue(1))));
    this.#database.replace(this.#name, this.#state().withRow(id, this.#accepted(values, this.#schema.names())));
    this.#database.note(id);
    return this.#row(id);
  }

  async update(id: number, changes: Values): Promise<boolean> {
    const sweep = this.#database.activeSweep;
    if (sweep) {
      sweep.write(this.#name, id, changes);
      return true;
    }
    const term = this.#id(id);
    if (!this.#present(term)) return false;
    this.#database.replace(this.#name, this.#state().withChanges(term, this.#accepted(changes, Object.keys(changes))));
    return true;
  }

  async delete(id: number): Promise<boolean> {
    this.#notInLoop('delete()');
    const term = this.#id(id);
    if (!this.#present(term)) return false;
    this.#database.replace(this.#name, this.#state().withoutRow(term));
    return true;
  }

  async where(filter: (row: AnyRow) => boolean): Promise<Iterable<AnyRow>> {
    this.#notInLoop('where()');
    return impersonate<Iterable<AnyRow>>(new RowSweep(this.#smt, this.#execution, this.#database, this.#name, this.#schema, filter));
  }

  async some(filter: (row: AnyRow) => boolean): Promise<boolean> {
    this.#notSwept('some()');
    const id = this.#smt.int(this.#smt.fresh(`some ${this.#name} row`));
    const passes = conditionTerm(this.#smt, this.#execution.plainly(this.#state().exists.at(id), () => filter(this.#row(id))));
    return impersonate<boolean>(new SymbolicBoolean(this.#smt, this.#smt.exists(id, this.#smt.and(this.#state().exists.at(id), passes)), undefined));
  }

  async sum(column: string, group?: Values): Promise<number> {
    this.#notSwept('sum()');
    if (!this.#schema.kind(column).summable) refuse(`the column "${column}" has no total: a total of decimal numbers depends on the order of the additions`);
    const chosen = this.#group(group);
    const total = chosen ? this.#state().groupTotal(chosen.by, column)?.at(chosen.key) : this.#state().total(column);
    return this.#exact(total ?? refuse(`no total for "${column}"`), `the total of "${column}"`);
  }

  async count(group?: Values): Promise<number> {
    this.#notSwept('count()');
    const chosen = this.#group(group);
    const count = chosen ? this.#state().groupCount(chosen.by)?.at(chosen.key) : this.#state().count;
    return this.#exact(count ?? refuse('no count for this group'), 'the number of rows');
  }

  #state() {
    return this.#database.state(this.#name);
  }

  /** Whether the row exists. The checker follows both answers, one in each run. */
  #present(id: IntTerm): boolean {
    if (!this.#execution.inRowLoop) this.#database.touch(this.#name, id);
    return this.#execution.decide(this.#state().exists.at(id));
  }

  #row(id: IntTerm): AnyRow {
    const state = this.#state();
    const columns = this.#schema.names().map((column) => [column, this.#schema.kind(column).symbolic(this.#smt, state.column(column).at(id), undefined)]);
    return impersonate<AnyRow>({ ...Object.fromEntries(columns), id: new SymbolicInteger(this.#smt, id, undefined) });
  }

  /** The terms of the values to write. A real store rejects a value outside its column, so both cases are followed. */
  #accepted(values: Values, columns: readonly string[]): Map<string, Term> {
    const terms = new Map<string, Term>();
    for (const column of columns) {
      assertUsable(values[column]);
      terms.set(column, this.#schema.kind(column).lift(this.#smt, values[column]));
    }
    const everyValueAccepted = this.#smt.and(...[...terms].map(([column, term]) => this.#schema.kind(column).accepts(this.#smt, term)));
    if (!this.#execution.decide(everyValueAccepted)) throw new StoreRejection('a value is outside its column');
    return terms;
  }

  /** A real store refuses a total that is too large to be exact, so both cases are followed. */
  #exact(total: IntTerm, what: string): number {
    const safe = this.#smt.intValue(Number.MAX_SAFE_INTEGER);
    if (!this.#execution.decide(this.#smt.and(total.le(safe), total.ge(safe.neg())))) throw new StoreRejection(`${what} is too large to be exact`);
    return impersonate<number>(new SymbolicInteger(this.#smt, total, undefined));
  }

  #group(group: Values | undefined): { readonly by: string; readonly key: IntTerm } | undefined {
    const chosen = this.#schema.group(group);
    if (!chosen) return undefined;
    const key = this.#id(chosen.key);
    this.#database.note(key);
    return { by: chosen.by, key };
  }

  #id(value: unknown): IntTerm {
    assertUsable(value);
    if (value instanceof SymbolicInteger) return value.term;
    if (typeof value === 'number' && Number.isSafeInteger(value)) return this.#smt.intValue(value);
    return refuse(`an id is a whole number, but the value is a ${describe(value)}`);
  }

  /** A loop over rows sees the table as it was before the loop, so it must not read this table again. */
  #notSwept(operation: string): void {
    if (this.#database.activeSweep?.table === this.#name) refuse(`inside a loop over the rows of "${this.#name}", ${operation} on the same table is not followed`);
  }

  #notInLoop(operation: string): void {
    if (this.#database.activeSweep) refuse(`inside a loop over rows, ${operation} is not followed: only the current row may change`);
  }
}
