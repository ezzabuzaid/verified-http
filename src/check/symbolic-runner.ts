import { CheckSession } from '../app/check-session.ts';
import type { RequestTarget } from '../host/transactional-host.ts';
import type { DatabaseSchema } from '../schema/database-schema.ts';
import type { BoolTerm, Smt } from '../smt/smt.ts';
import { SymbolicDatabase } from '../store/symbolic/symbolic-database.ts';
import { Decisions, Execution, executions } from './execution.ts';
import { SymbolicRequest } from './symbolic-request.ts';
import { runUntilItWaits, StillWaiting } from './waiting.ts';

export interface Route {
  readonly method: string;
  readonly path: string;
}

/** The farthest moment that the clock of a check run shows, in milliseconds since 1970. */
const FARTHEST_NOW = 4_000_000_000_000_000;

/** One run of one handler along one path: what it was given and what it did. */
export class SymbolicRun {
  readonly execution: Execution;
  readonly database: SymbolicDatabase;
  readonly request: SymbolicRequest;
  readonly status: number;
  /** Why the checker cannot follow this path. It is read once, so late work that a timer starts cannot change a verdict. */
  readonly reasonGivenUp: string | undefined;
  readonly #smt: Smt;

  constructor(smt: Smt, execution: Execution, database: SymbolicDatabase, request: SymbolicRequest, status: number) {
    this.#smt = smt;
    this.execution = execution;
    this.database = database;
    this.request = request;
    this.status = status;
    this.reasonGivenUp = execution.reasonGivenUp;
  }

  /** A request that fails is undone, so only a request that succeeds changes the data. */
  get committed(): boolean {
    return this.status < 500;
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
      const response = await runUntilItWaits(() => executions.run(execution, () => this.#answer(execution, route.path, init, env)));
      let status = 500;
      if (response instanceof StillWaiting) {
        execution.abandon('the handler waits for something outside the store: a timer, a network call or a promise that nothing resolves');
        execution.close();
      } else {
        status = response.status;
      }
      if (count === 256) execution.abandon('the handler has more than 256 paths');
      const run: SymbolicRun = new SymbolicRun(this.#smt, execution, database, request, status);
      decisions = run.reasonGivenUp ? undefined : execution.nextDecisions();
      yield run;
    }
  }

  /** The answer of the handler. The run closes with it, before any work that the handler did not await can go on. */
  async #answer(execution: Execution, path: string, init: RequestInit, env: object): Promise<Response> {
    try {
      return await this.#app.request(path, init, env);
    } finally {
      execution.close();
    }
  }
}
