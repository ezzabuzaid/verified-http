import { GaveUp } from '../check/ending.ts';
import { Decisions, Execution, executions, refuse } from '../check/execution.ts';
import type { FrontEnd, Route } from '../check/front-end.ts';
import { Refusal } from '../check/refusal.ts';
import type { AnyInvariant } from '../check/route-prover.ts';
import { SymbolicRequest } from '../check/symbolic-request.ts';
import { SymbolicRun } from '../check/symbolic-run.ts';
import type { Smt } from '../smt/smt.ts';
import { SymbolicDatabase } from '../store/symbolic/symbolic-database.ts';
import { Thrown } from './completion.ts';
import { Answer, Context } from './context.ts';
import { nextHandler } from './framework.ts';
import { callHandler } from './functions.ts';
import { isHttpException } from './http-exception.ts';
import { readInput } from './input.ts';
import type { InterpretedApp } from './interpreted-app.ts';
import { moduleState } from './module-state.ts';
import type { Registration } from './registration.ts';
import { evaluateInvariant } from './rows.ts';
import { OtherCodeRan, StateRule } from './state-rule.ts';

/** The most paths that a route may have. `SymbolicRunner` stops there too. */
const MOST_PATHS = 256;

/** Why the interpreter does not follow a route at all, whatever its handler does. */
function obstacleOf(route: Registration, all: readonly Registration[]): string | undefined {
  const other = all.find((each) => each !== route && each.meets(route));
  if (other) return `a request can match ${route.describe()}${route.line.describe()} and ${other.describe()}${other.line.describe()}, and the interpreter does not follow which of them answers`;
  // Such a request has no body, and the schema judges an empty value before the handler runs.
  if (route.method === 'GET' && route.input) return `the interpreter does not follow a GET route with an input()${route.line.describe()}`;
  return undefined;
}

/** Interprets the handler of a route on symbolic values, once for each path through it. Node.js runs no code of the app. */
export class InterpretingRunner implements FrontEnd {
  readonly #smt: Smt;
  readonly #app: InterpretedApp;
  readonly #rule: StateRule;

  /** It follows every path of every route once, so that each verdict knows whether the app has code that nobody followed. */
  constructor(smt: Smt, app: InterpretedApp) {
    this.#smt = smt;
    this.#app = app;
    this.#rule = new StateRule(app.registrations, app.unread, (route) => this.#eachPath(route, obstacleOf(route, app.registrations)));
  }

  /** Each method and path once. Two registrations of the same one give one route, which is UNKNOWN. */
  get routes(): readonly Route[] {
    return [...new Map(this.#app.registrations.map((each) => [each.describe(), each])).values()].map(({ method, path }) => ({ method, path }));
  }

  /** The invariants as the prover calls them. One that reads something which a request may change is refused. */
  get invariants(): Readonly<Record<string, AnyInvariant>> {
    const each = Object.entries(this.#app.invariants).map(([name, invariant]): [string, AnyInvariant] => [
      name,
      (db) => {
        const { result, access } = moduleState.watchInvariant(() => evaluateInvariant(invariant, db));
        const reason = this.#rule.reasonAgainstReads(access.reads);
        return reason === undefined ? (result as boolean) : refuse(`the interpreter does not know the invariant, because ${reason}`);
      },
    ]);
    return Object.fromEntries(each);
  }

  async *paths({ method, path }: Route): AsyncGenerator<SymbolicRun> {
    const route = this.#app.registrations.find((each) => each.method === method && each.path === path);
    if (!route) throw new TypeError(`the app has no route ${method} ${path}`);
    // A route with one refused path is UNKNOWN, so the prover need not see the others.
    const refusal = this.#rule.refusalOf(route);
    yield* this.#eachPath(route, refusal);
    const doubt = this.#rule.doubtAbout(route);
    if (refusal === undefined && doubt !== undefined) yield this.#pathBehind(doubt);
  }

  /** The path of a request that comes after code which nobody followed. Nothing is known of it, not even its body, so the solver finds it possible for every route. */
  #pathBehind(doubt: string): SymbolicRun {
    const execution = new Execution(this.#smt, new Decisions(), this.#smt.int('now'));
    return new SymbolicRun(this.#smt, execution, new SymbolicDatabase(this.#app.schema, this.#smt, execution), new SymbolicRequest(this.#smt), new OtherCodeRan(doubt));
  }

  /** @param obstacle why the handler is not followed. Then there is one path, which gives up. */
  *#eachPath(route: Registration, obstacle: string | undefined): Generator<SymbolicRun> {
    for (let decisions: Decisions | undefined = new Decisions(), count = 1; decisions; count += 1) {
      const execution: Execution = new Execution(this.#smt, decisions, this.#smt.int('now'));
      const database = new SymbolicDatabase(this.#app.schema, this.#smt, execution);
      const request = new SymbolicRequest(this.#smt);
      const status = executions.run(execution, () => this.#statusOf(execution, () => this.#answer(route, database, request, obstacle)));
      const judged = execution.judge(new Response(null, { status }));
      const ending = judged instanceof GaveUp || count < MOST_PATHS ? judged : new GaveUp(`the handler has more than ${MOST_PATHS} paths`);
      decisions = ending instanceof GaveUp ? undefined : execution.nextDecisions();
      yield new SymbolicRun(this.#smt, execution, database, request, ending);
    }
  }

  #answer(route: Registration, database: SymbolicDatabase, request: SymbolicRequest, obstacle: string | undefined): Answer {
    // A refused route has its body too when that can be read, because the replay takes its requests from it.
    const body = route.input && route.method !== 'GET' ? { value: readInput(request, route.input) } : undefined;
    if (obstacle !== undefined) return refuse(obstacle);
    const answer = callHandler(route.handler, [new Context(database.tables(), body), nextHandler]);
    return answer instanceof Answer ? answer : refuse(`the handler gives something else than the answer of c.json()${route.line.describe()}`);
  }

  /**
   * The status of the answer. For an error that nobody caught it is what the error handler of `defineApp` answers: the status of an `HTTPException`, and 500 for everything else.
   * The host undoes a request with 500 or more.
   */
  #statusOf(execution: Execution, answer: () => Answer): number {
    try {
      return answer().status;
    } catch (error) {
      if (error instanceof Refusal) {
        execution.failed(error);
        return 500;
      }
      if (!(error instanceof Thrown)) throw error;
      execution.failed(error.value);
      return isHttpException(error.value) ? error.value.status : 500;
    } finally {
      execution.close();
    }
  }
}
