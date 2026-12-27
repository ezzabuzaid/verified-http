import { CheckSession } from '../app/check-session.ts';
import { jsonRequest } from '../host/json-request.ts';
import type { RequestTarget } from '../host/transactional-host.ts';
import type { DatabaseSchema } from '../schema/database-schema.ts';
import type { Smt } from '../smt/smt.ts';
import { SymbolicDatabase } from '../store/symbolic/symbolic-database.ts';
import { GaveUp } from './ending.ts';
import type { Ending } from './ending.ts';
import { Decisions, Execution, executions } from './execution.ts';
import type { FrontEnd, Route } from './front-end.ts';
import { PromisedTable } from './promised-table.ts';
import { SymbolicRequest } from './symbolic-request.ts';
import { SymbolicRun } from './symbolic-run.ts';
import { runUntilItWaits } from './waiting.ts';

/** Runs the rewritten code of a route on symbolic values, once for each path through its handler. */
export class SymbolicRunner implements FrontEnd {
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
      const init = jsonRequest(route.method, {});
      const tables = Object.fromEntries(Object.entries(database.tables()).map(([name, table]) => [name, new PromisedTable(table)]));
      const env = { ...tables, check: new CheckSession(execution, request) };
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
