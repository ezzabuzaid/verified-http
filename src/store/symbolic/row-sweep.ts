import { Decisions, refuse } from '../../check/execution.ts';
import type { RowDecider } from '../../check/execution.ts';
import type { TableSchema } from '../../schema/database-schema.ts';
import type { BoolTerm, IntTerm, Smt, Term } from '../../smt/smt.ts';
import { impersonate } from '../../symbolic/symbolic.ts';
import type { Scope } from '../../symbolic/symbolic.ts';
import { conditionTerm } from '../../symbolic/symbolic-boolean.ts';
import { SymbolicInteger } from '../../symbolic/symbolic-integer.ts';
import { StoreRejection } from '../table.ts';
import type { AnyRow } from '../table.ts';
import type { OpenDatabase, SymbolicDatabase } from './symbolic-database.ts';

/** What the rewriter saw in the body of a `for…of` loop. A loop over rows is sound only when all three are false. */
export interface LoopFacts {
  readonly assignsOuter: boolean;
  readonly exitsEarly: boolean;
  readonly callsOutside: boolean;
}

/** One path through the body of the loop: the conditions that lead to it and what it writes to the row. */
class RowPath {
  readonly decisions: Decisions;
  readonly guards: BoolTerm[] = [];
  readonly writes = new Map<string, Term>();

  constructor(decisions: Decisions) {
    this.decisions = decisions;
  }
}

/**
 * A `for…of` loop over the rows of a table of any size.
 * The body runs on one row that stands for every row: once for each path through the body.
 * Then the sweep states the effect for all rows at once:
 * "each row that passes the filter and takes path 1 gets these values, path 2 those, …".
 * This is sound only when the body reads and writes its own row and nothing that the loop changes.
 */
export class RowSweep implements Scope, RowDecider {
  readonly table: string;
  readonly #smt: Smt;
  readonly #database: SymbolicDatabase;
  readonly #schema: TableSchema;
  readonly #id: IntTerm;
  readonly #row: AnyRow;
  readonly #matches: BoolTerm;
  #path: RowPath | undefined;
  #closed = false;

  constructor(smt: Smt, database: SymbolicDatabase, table: string, schema: TableSchema, filter: (row: AnyRow) => boolean) {
    this.#smt = smt;
    this.#database = database;
    this.table = table;
    this.#schema = schema;
    this.#id = smt.int(smt.fresh(`each ${table} row`));
    const open = this.#open();
    const state = open.state(table);
    const columns = schema.names().map((column) => [column, schema.kind(column).symbolic(smt, state.column(column).at(this.#id), this)]);
    this.#row = impersonate<AnyRow>({ ...Object.fromEntries(columns), id: new SymbolicInteger(smt, this.#id, this) });
    this.#matches = smt.and(state.exists.at(this.#id), conditionTerm(smt, open.run.plainly(state.exists.at(this.#id), () => filter(this.#row))));
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** The rows as the rewritten `for…of` reads them: the one row, once for each path through the body. */
  *rows(facts: LoopFacts): Generator<AnyRow> {
    if (facts.assignsOuter) refuse('a loop over rows changes a variable from outside the loop: use sum() or count() for a total');
    if (facts.exitsEarly) refuse('a loop over rows stops early: use some() to ask whether a row exists');
    if (facts.callsOutside) refuse('a loop over rows calls code other than the store');
    const paths: RowPath[] = [];
    this.#open().sweep(this);
    try {
      for (let decisions: Decisions | undefined = new Decisions(); decisions; decisions = this.#path?.decisions.next()) {
        if (paths.length === 64) refuse('the body of a loop over rows has more than 64 paths');
        this.#path = new RowPath(decisions);
        paths.push(this.#path);
        yield this.#row;
      }
    } finally {
      this.#closed = true;
      this.#open().sweep(undefined);
    }
    this.#apply(paths);
  }

  decide(condition: BoolTerm): boolean {
    const path = this.#current();
    const taken = path.decisions.take();
    path.guards.push(taken ? condition : this.#smt.not(condition));
    return taken;
  }

  conditions(): readonly BoolTerm[] {
    return [this.#matches, ...(this.#path?.guards ?? [])];
  }

  /** A write of the body. Only the current row of the swept table may change. */
  write(table: string, id: unknown, changes: Readonly<Record<string, unknown>>): void {
    if (table !== this.table || id !== this.#row.id) refuse('inside a loop over rows, only the current row may change');
    for (const [column, value] of Object.entries(changes)) this.#current().writes.set(column, this.#schema.kind(column).lift(this.#smt, value));
  }

  /** Array methods would need the number of rows, which is not known. */
  get length(): never {
    return refuse('the rows of where() have no known length: read them with a for…of loop, or use count()');
  }

  [Symbol.iterator](): never {
    return refuse('read the rows of where() with a for…of loop');
  }

  /** The body can wait between two rows, and the handler can answer meanwhile. So each step asks again. */
  #open(): OpenDatabase {
    return this.#database.open(`a loop over the rows of the table "${this.table}"`);
  }

  #current(): RowPath {
    return this.#path ?? refuse('a loop over rows was used after it ended');
  }

  #apply(paths: readonly RowPath[]): void {
    const smt = this.#smt;
    const open = this.#open();
    const state = open.state(this.table);
    const written = new Set(paths.flatMap((path) => [...path.writes.keys()]));
    if (written.size === 0) return;
    const next = new Map<string, Term>();
    for (const column of written) {
      let value = state.column(column).at(this.#id);
      for (const path of paths.toReversed()) {
        const write = path.writes.get(column);
        if (write) value = smt.ite(smt.and(this.#matches, ...path.guards), write, value);
      }
      next.set(column, value);
    }
    const accepted = [...next].map(([column, value]) => this.#schema.kind(column).accepts(smt, value));
    const everyRowAccepted = smt.forAll(this.#id, smt.implies(state.exists.at(this.#id), smt.and(...accepted)));
    if (!open.run.decide(everyRowAccepted)) throw new StoreRejection('a value written in a loop over rows is outside its column');
    open.replace(this.table, state.rewritten(this.#id, next, (fact) => open.run.assume(fact)));
  }
}
