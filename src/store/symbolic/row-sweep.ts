import { Decisions, executions, refuse } from '../../check/execution.ts';
import type { RowDecider } from '../../check/execution.ts';
import { rowTurns } from '../../check/row-turns.ts';
import type { TableSchema } from '../../schema/database-schema.ts';
import type { BoolTerm, IdMap, IntTerm, Smt, Term } from '../../smt/smt.ts';
import { symbolicRecord } from '../../symbolic/symbolic.ts';
import type { Scope } from '../../symbolic/symbolic.ts';
import { conditionTerm } from '../../symbolic/symbolic-boolean.ts';
import { SymbolicInteger } from '../../symbolic/symbolic-integer.ts';
import { StoreRejection } from '../table.ts';
import type { AnyRow } from '../table.ts';
import type { OpenDatabase, SymbolicDatabase } from './symbolic-database.ts';

/** One path through the body of the loop: the conditions that lead to it and what it writes to the row. */
class RowPath {
  readonly decisions: Decisions;
  readonly guards: BoolTerm[] = [];
  readonly writes = new Map<string, Term>();
  /** Every answer that the body got so far, in order. Two paths with the same answers are at the same place of the body. */
  answers = '';
  /** The line of the app whose write the store refused on this path. */
  refusedAt: string | undefined;

  constructor(decisions: Decisions) {
    this.decisions = decisions;
  }
}

/**
 * A `for…of` loop over the rows of a table of any size.
 * The body runs on one row that stands for every row: once for each path through the body.
 * Then the sweep states the effect for all rows at once:
 * "each row that passes the filter and takes path 1 gets these values, path 2 those, …".
 * This is sound only when the body changes nothing but its own row and what it made itself, and when it runs to its end for every row.
 * Both are decided while the body runs: the sweep refuses a loop that ends early (`#stopEarly` has the one exception), and `Operators.changes` and `Operators.changed` refuse a write to something older than the turn.
 */
export class RowSweep implements Scope, RowDecider {
  readonly table: string;
  readonly #smt: Smt;
  readonly #database: SymbolicDatabase;
  readonly #schema: TableSchema;
  readonly #id: IntTerm;
  readonly #row: AnyRow;
  readonly #matches: BoolTerm;
  /** Which rows existed at `where()`. */
  readonly #exists: IdMap<BoolTerm>;
  /** What the handler decided about every row that comes to a place of the body. Each path runs the body from its start, so it comes to the same places again. */
  readonly #aboutEveryRow = new Map<string, boolean>();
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
    this.#exists = state.exists;
    const columns = schema.names().map((column) => [column, schema.kind(column).symbolic(smt, state.column(column).at(this.#id), this)] as const);
    this.#row = symbolicRecord<AnyRow>([...columns, ['id', new SymbolicInteger(smt, this.#id, this)]]);
    this.#matches = smt.and(state.exists.at(this.#id), conditionTerm(smt, open.run.plainly(state.exists.at(this.#id), () => filter(this.#row))));
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** The rows as the rewritten `for…of` reads them: the one row, once for each path through the body. */
  *rows(): Generator<AnyRow> {
    const paths: RowPath[] = [];
    const outer = rowTurns.current();
    let isAtItsEnd = false;
    const open = this.#open();
    // The end of the inner loop would end the outer one too, and what the outer body does after it would count once.
    if (open.activeSweep) refuse('a loop over rows inside another loop over rows is not followed');
    open.sweep(this);
    // The handler can read the same rows again after it changed the table.
    this.#aboutEveryRow.clear();
    try {
      for (let decisions: Decisions | undefined = new Decisions(); decisions; decisions = this.#path?.decisions.next()) {
        if (paths.length === 64) refuse('the body of a loop over rows has more than 64 paths');
        this.#path = new RowPath(decisions);
        paths.push(this.#path);
        yield* this.#turn();
      }
      isAtItsEnd = true;
    } finally {
      rowTurns.resume(outer);
      this.#closed = true;
      this.#open().sweep(undefined);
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
  *#turn(): Generator<AnyRow> {
    const turn = rowTurns.begin();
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
    open.replace(this.table, state.rewritten(this.#id, next, (fact) => open.run.assume(fact)));
  }
}
