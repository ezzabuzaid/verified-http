import { Decisions, executions, refuse } from '../../check/execution.ts';
import type { RowDecider } from '../../check/execution.ts';
import type { TableSchema } from '../../schema/database-schema.ts';
import type { BoolTerm, IdMap, IntTerm, Smt, Term } from '../../smt/smt.ts';
import { symbolicRecord } from '../../symbolic/symbolic.ts';
import type { Scope } from '../../symbolic/symbolic.ts';
import { conditionTerm, SymbolicBoolean } from '../../symbolic/symbolic-boolean.ts';
import { SymbolicInteger } from '../../symbolic/symbolic-integer.ts';
import { StoreRejection } from '../table.ts';
import type { AnyRow } from '../table.ts';
import type { OpenDatabase, SymbolicDatabase } from './symbolic-database.ts';

/** One path through the body of the loop: the conditions that lead to it and what it writes to the row. */
class RowPath {
  readonly decisions: Decisions;
  readonly guards: BoolTerm[] = [];
  readonly writes = new Map<string, Term>();
  /** The other tables of which the body holds a row that no fact ties to their totals. */
  readonly held = new Set<string>();
  /** The other tables that the body asked for a total. */
  readonly totalled = new Set<string>();
  /** Every answer that the body got so far, in order. Two paths with the same answers are at the same place of the body. */
  answers = '';
  /** The line of the app whose write the store refused on this path. */
  refusedAt: string | undefined;

  constructor(decisions: Decisions) {
    this.decisions = decisions;
  }
}

/** The record that a front end keeps of the turns of a loop over rows. A turn begins before the body gets the row, and it ends when the body is done, however that ended. */
export interface TurnRecord {
  begin(): { end(): void };
}

/**
 * A `for…of` loop over the rows of a table of any size.
 * The body runs on one row that stands for every row: once for each path through the body.
 * Then the sweep states the effect for all rows at once:
 * "each row that passes the filter and takes path 1 gets these values, path 2 those, …".
 * This is sound only when the body changes nothing but its own row and what it made itself, and when it runs to its end for every row.
 * Both are decided while the body runs: the sweep refuses a loop that ends early (`#stopEarly` has the one exception), and the front end that runs the body refuses a write to something older than the turn: the executor in `Operators.changes` and `Operators.changed`, the interpreter in `Calls.change` through `TurnFrame`.
 */
export class RowSweep implements Scope, RowDecider {
  readonly table: string;
  readonly #smt: Smt;
  readonly #database: SymbolicDatabase;
  readonly #schema: TableSchema;
  readonly #id: IntTerm;
  readonly #row: AnyRow;
  /** Whether the row exists and passes the filter of `where()`, and each one that came after it. */
  #matches: BoolTerm;
  /** Which rows existed at `where()`. */
  readonly #exists: IdMap<BoolTerm>;
  /** What the handler decided about every row that comes to a place of the body. Each path runs the body from its start, so it comes to the same places again. */
  readonly #aboutEveryRow = new Map<string, boolean>();
  #path: RowPath | undefined;
  #isRead = false;
  /** Whether the loop that runs now is not the first one over these rows. `where()` gives an iterator, and a real request finds no row left in one that it read before. So nothing that this loop does counts. */
  #isReadAgain = false;
  #closed = false;

  constructor(smt: Smt, database: SymbolicDatabase, table: string, schema: TableSchema, filter: (row: AnyRow) => boolean) {
    this.#smt = smt;
    this.#database = database;
    this.table = table;
    this.#schema = schema;
    this.#id = smt.int(smt.fresh(`each ${table} row`));
    const open = this.#open();
    const state = open.state(table);
    this.#exists = state.exists;
    const columns = schema.names().map((column) => [column, schema.kind(column).symbolic(smt, state.column(column).at(this.#id), this)] as const);
    this.#row = symbolicRecord<AnyRow>([...columns, ['id', new SymbolicInteger(smt, this.#id, this)]]);
    this.#matches = smt.and(state.exists.at(this.#id), conditionTerm(smt, open.run.plainly(state.exists.at(this.#id), () => filter(this.#row))));
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Only the rows that also pass this filter are left. It reads each row as it was at `where()`. */
  narrow(filter: (row: AnyRow) => boolean): void {
    this.#matches = this.#smt.and(this.#matches, this.#says(filter));
  }

  /** Whether one of the rows passes. */
  some(filter: (row: AnyRow) => boolean): SymbolicBoolean {
    return new SymbolicBoolean(this.#smt, this.#smt.exists(this.#id, this.#smt.and(this.#matches, this.#says(filter))), undefined);
  }

  /** Whether each of the rows passes. */
  every(filter: (row: AnyRow) => boolean): SymbolicBoolean {
    return new SymbolicBoolean(this.#smt, this.#smt.forAll(this.#id, this.#smt.implies(this.#matches, this.#says(filter))), undefined);
  }

  #says(filter: (row: AnyRow) => boolean): BoolTerm {
    return conditionTerm(this.#smt, this.#open().run.plainly(this.#matches, () => filter(this.#row)));
  }

  /**
   * The rows as a `for…of` reads them: the one row, once for each path through the body.
   * @param turns the record of the front end that runs the body
   */
  *rows(turns: TurnRecord): Generator<AnyRow> {
    const paths: RowPath[] = [];
    this.#isReadAgain = this.#isRead;
    this.#isRead = true;
    let isAtItsEnd = false;
    const open = this.#open();
    // The end of the inner loop would end the outer one too, and what the outer body does after it would count once.
    if (open.activeSweep) refuse('a loop over rows inside another loop over rows is not followed');
    open.sweep(this);
    try {
      for (let decisions: Decisions | undefined = new Decisions(); decisions; decisions = this.#path?.decisions.next()) {
        if (paths.length === 64) refuse('the body of a loop over rows has more than 64 paths');
        this.#path = new RowPath(decisions);
        paths.push(this.#path);
        yield* this.#turn(turns);
      }
      isAtItsEnd = true;
    } finally {
      this.#closed = true;
      this.#open().sweep(undefined);
      // The body ran, because a reason that it gives names a line.
      if (this.#isReadAgain) refuse('the rows of where() were read a second time, and a real request finds none left then: call where() again');
      // A `break`, a `return` or an error ends the loop here, on one path of the body. The other paths did not run, and which rows had their turn is not known.
      if (!isAtItsEnd) this.#stopEarly();
    }
    this.#apply(paths);
  }

  /**
   * The loop ends before its last row. After a write that the store refused, the usual end is a request that fails, and the host undoes that one.
   * So the run goes on, as long as nothing depends on the rows that had their turn before.
   *
   * This run stands for the tables on which the loop does end. That is exact, because some row takes this very path:
   * the refusal is a path of its own only when a row is refused there, and `decide` keeps that true for each question after it.
   * A row before that one can end the loop on another path. Another run of the handler comes to that path, and there the route is UNKNOWN too, unless the host undoes the request.
   */
  #stopEarly(): void {
    const { refusedAt } = this.#current();
    if (refusedAt === undefined) refuse('a loop over rows stops early: use some() to ask whether a row exists');
    const reason = `a loop over the rows of the table "${this.table}" stopped after the store refused a write${refusedAt}, and the rows before that one keep their writes, so what the table holds then is not known. Catch the error in the body and let the loop go on`;
    this.#open().run.losesTables(reason);
  }

  /** The body on the one row, in a turn of its own. */
  *#turn(turns: TurnRecord): Generator<AnyRow> {
    const turn = turns.begin();
    try {
      yield this.#row;
    } finally {
      turn.end();
    }
  }

  /**
   * A question of the body about its row. After a refused write, `#stopEarly` needs a real row on each path.
   * So there the handler decides first whether all rows give one answer, and only when they do not, the body has a path for each side.
   */
  decide(condition: BoolTerm): boolean {
    if (this.#current().refusedAt === undefined) return this.#takeSide(condition);
    if (this.#holdsForEveryRow(condition)) return true;
    if (this.#holdsForEveryRow(this.#smt.not(condition))) return false;
    return this.#takeSide(condition);
  }

  /** One path of the body for each side. */
  #takeSide(condition: BoolTerm): boolean {
    const path = this.#current();
    const taken = path.decisions.take();
    path.guards.push(taken ? condition : this.#smt.not(condition));
    path.answers += taken ? 'yes,' : 'no,';
    return taken;
  }

  conditions(): readonly BoolTerm[] {
    return [this.#matches, ...(this.#path?.guards ?? [])];
  }

  /** The body read a row of another table, or it knows that one exists. */
  holdsRow(table: string): void {
    this.#current().held.add(table);
    this.#refuseTotalBesideRow(table);
  }

  /** The body asks for a total of another table. */
  asksTotal(table: string): void {
    this.#current().totalled.add(table);
    this.#refuseTotalBesideRow(table);
  }

  /**
   * The facts that tie a total to the rows (`SumLemmas`) name the rows that the handler read, and none that the body of a loop read.
   * So a total could be 0 beside a row that the body holds, and that is no table of a real store. The order of the two does not matter.
   */
  #refuseTotalBesideRow(table: string): void {
    const { held, totalled } = this.#current();
    if (held.has(table) && totalled.has(table)) refuse(`inside a loop over rows, a total of the table "${table}" is not followed when the loop also reads a row of that table`);
  }

  /**
   * An `update()` of the body. It answers as a real store does: false when the row is gone, and an error when a column does not hold the value.
   * Only the current row of the swept table may change.
   */
  update(table: string, id: unknown, changes: Readonly<Record<string, unknown>>): boolean {
    if (table !== this.table || id !== this.#row.id) refuse('inside a loop over rows, only the current row may change');
    const path = this.#current();
    const { exists } = this.#open().state(this.table);
    // The body cannot delete. So a row can be gone only when the handler changed which rows exist between `where()` and the loop.
    if (exists !== this.#exists && !this.#isTrue(exists.at(this.#id))) return false;
    const writes = Object.entries(changes).map(([column, value]) => {
      const kind = this.#schema.kind(column);
      return { kind, column, value, term: kind.lift(this.#smt, value) };
    });
    // Nobody has to ask about a plain value that the column holds.
    const inDoubt = writes.filter(({ kind, value }) => !kind.admits(value)).map(({ kind, term }) => kind.accepts(this.#smt, term));
    if (inDoubt.length > 0 && !this.#isTrue(this.#smt.and(...inDoubt))) {
      path.refusedAt = executions.place();
      throw new StoreRejection('a value is outside its column');
    }
    for (const { column, term } of writes) path.writes.set(column, term);
    return true;
  }

  /**
   * Whether a condition holds for the current row.
   * It asks first about every row that comes to this line. Only when one of them is different, the body has a path for each side.
   */
  #isTrue(condition: BoolTerm): boolean {
    if (this.#current().refusedAt !== undefined) return this.decide(condition);
    return this.#holdsForEveryRow(condition) || this.#takeSide(condition);
  }

  /** Whether a condition holds for every row that comes to this place of the body. The handler decides it, so another run takes the other answer. */
  #holdsForEveryRow(condition: BoolTerm): boolean {
    // Nothing of this loop counts, so the body has a path for each side, and the handler needs none.
    if (this.#isReadAgain) return false;
    const path = this.#current();
    const place = path.answers;
    let everyRow = this.#aboutEveryRow.get(place);
    if (everyRow === undefined) {
      const { run } = this.#open();
      const comesHere = this.#smt.and(...this.conditions());
      everyRow = run.decideForEveryRow(this.#smt.forAll(this.#id, this.#smt.implies(comesHere, condition)));
      this.#aboutEveryRow.set(place, everyRow);
    }
    path.answers += everyRow ? 'every row,' : 'not every row,';
    return everyRow;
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
    open.replace(this.table, state.rewritten(this.#id, next, (fact) => open.run.assume(fact)));
  }
}
