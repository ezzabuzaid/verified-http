import { CheckSession } from '../app/check-session.ts';
import { DeadlineExceeded } from '../host/deadline.ts';
import type { Deadline } from '../host/deadline.ts';
import type { RequestTarget } from '../host/transactional-host.ts';
import type { DatabaseSchema } from '../schema/database-schema.ts';
import type { BoolTerm, Smt } from '../smt/smt.ts';
import { SymbolicDatabase } from '../store/symbolic/symbolic-database.ts';
import { Decisions, Execution, executions } from './execution.ts';
import { SymbolicRequest } from './symbolic-request.ts';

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
  readonly #smt: Smt;

  constructor(smt: Smt, execution: Execution, database: SymbolicDatabase, request: SymbolicRequest, status: number) {
    this.#smt = smt;
    this.execution = execution;
    this.database = database;
    this.request = request;
    this.status = status;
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
  readonly #deadline: Deadline;

  constructor(smt: Smt, app: RequestTarget, schema: DatabaseSchema, deadline: Deadline) {
    this.#smt = smt;
    this.#app = app;
    this.#schema = schema;
    this.#deadline = deadline;
  }

  async *paths(route: Route): AsyncGenerator<SymbolicRun> {
    for (let decisions: Decisions | undefined = new Decisions(), count = 1; decisions; count += 1) {
      const execution: Execution = new Execution(this.#smt, decisions, this.#smt.int('now'));
      const database = new SymbolicDatabase(this.#schema, this.#smt, execution);
      const request = new SymbolicRequest(this.#smt);
      const init = { method: route.method, headers: { 'content-type': 'application/json' }, body: '{}' };
      const env = { ...database.tables(), check: new CheckSession(execution, request) };
      let status = 500;
      try {
        status = (await this.#deadline.race(executions.run(execution, async () => this.#app.request(route.path, init, env)))).status;
      } catch (error) {
        if (!(error instanceof DeadlineExceeded)) throw error;
        execution.abandon('the handler did not finish in time');
      }
      if (count === 256) execution.abandon('the handler has more than 256 paths');
      yield new SymbolicRun(this.#smt, execution, database, request, status);
      decisions = execution.reasonGivenUp ? undefined : execution.nextDecisions();
    }
  }
}
