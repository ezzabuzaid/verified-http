import { CheckSession } from '../app/check-session.ts';
import type { RequestTarget } from '../host/transactional-host.ts';
import type { DatabaseSchema } from '../schema/database-schema.ts';
import type { BoolTerm, Smt } from '../smt/smt.ts';
import { SymbolicDatabase } from '../store/symbolic/symbolic-database.ts';
import type { TableState } from '../store/symbolic/table-state.ts';
import { GaveUp } from './ending.ts';
import type { Ending, MeantEnding } from './ending.ts';
import { Decisions, Execution, executions } from './execution.ts';
import { SymbolicRequest } from './symbolic-request.ts';
import { runUntilItWaits } from './waiting.ts';

export interface Route {
  readonly method: string;
  readonly path: string;
}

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

/** Runs a route on symbolic values, once for each path through its handler. */
export class SymbolicRunner {
  readonly #smt: Smt;
  readonly #app: RequestTarget;
  readonly #schema: DatabaseSchema;

  constructor(smt: Smt, app: RequestTarget, schema: DatabaseSchema) {
    this.#smt = smt;
    this.#app = app;
    this.#schema = schema;
  }

  async *paths(route: Route): AsyncGenerator<SymbolicRun> {
    for (let decisions: Decisions | undefined = new Decisions(), count = 1; decisions; count += 1) {
      const execution: Execution = new Execution(this.#smt, decisions, this.#smt.int('now'));
      const database = new SymbolicDatabase(this.#schema, this.#smt, execution);
      const request = new SymbolicRequest(this.#smt);
      const init = { method: route.method, headers: { 'content-type': 'application/json' }, body: '{}' };
      const env = { ...database.tables(), check: new CheckSession(execution, request) };
      const answer = await runUntilItWaits(() => executions.run(execution, () => this.#answer(execution, route.path, init, env)));
      const judged = execution.judge(answer);
      // The last path stands for all the paths after it, so not even an error that no request can meet may end it in another way.
      const ending: Ending = judged instanceof GaveUp || count < 256 ? judged : new GaveUp('the handler has more than 256 paths');
      // An error that nobody meant ends only its own path. The other paths can still show a bug.
      decisions = ending instanceof GaveUp ? undefined : execution.nextDecisions();
      yield new SymbolicRun(this.#smt, execution, database, request, ending);
    }
  }

  /** The answer of the handler. The run closes with it, before any work that the handler did not await can go on. */
  async #answer(execution: Execution, path: string, init: RequestInit, env: object): Promise<Response> {
    try {
      return await this.#app.request(path, init, env);
    } catch (error) {
      // The error handler of the app threw too. The host answers 500 then.
      execution.failed(error);
      return new Response(null, { status: 500 });
    } finally {
      execution.close();
    }
  }
}
