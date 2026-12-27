import type { BoolTerm, Smt } from '../smt/smt.ts';
import type { SymbolicDatabase } from '../store/symbolic/symbolic-database.ts';
import type { TableState } from '../store/symbolic/table-state.ts';
import type { Ending, MeantEnding } from './ending.ts';
import type { Execution } from './execution.ts';
import type { SymbolicRequest } from './symbolic-request.ts';

/** The farthest moment that the clock of a check run shows, in milliseconds since 1970. */
const FARTHEST_NOW = 4_000_000_000_000_000;

/** One run of one handler along one path: what it was given, what it did and how it ended. */
export class SymbolicRun {
  readonly execution: Execution;
  readonly database: SymbolicDatabase;
  readonly request: SymbolicRequest;
  readonly ending: Ending;
  readonly #smt: Smt;

  constructor(smt: Smt, execution: Execution, database: SymbolicDatabase, request: SymbolicRequest, ending: Ending) {
    this.#smt = smt;
    this.execution = execution;
    this.database = database;
    this.request = request;
    this.ending = ending;
  }

  /** The database after the request. A request that fails is undone. Only an ending that says something about the app has a database after it. */
  after(ending: MeantEnding): ReadonlyMap<string, TableState> {
    return ending.committed ? this.database.after() : this.database.before();
  }

  /** What is true before the request, whatever the handler does. */
  given(): BoolTerm[] {
    return [...this.database.wellFormed(), ...this.requestFacts()];
  }

  /** What is true of the request and of the clock. */
  requestFacts(): BoolTerm[] {
    const now = this.execution.clock;
    const clockIsSane = this.#smt.and(now.ge(this.#smt.intValue(0)), now.le(this.#smt.intValue(FARTHEST_NOW)));
    return [...this.request.allowed, clockIsSane];
  }
}
