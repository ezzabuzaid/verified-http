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
import { unreadableBody } from './http-exception.ts';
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

/** One kind of request: who answers it, and what happens to an error on the way. */
interface RequestKind {
  /** The value that `input()` gives, when the request reaches one that accepts its body. */
  readonly bodyOf: (request: SymbolicRequest) => { readonly value: unknown } | undefined;
  readonly answer: (context: Context) => Answer;
  /**
   * How often Hono asks an error handler that throws each time, before the request fails.
   * An error that leaves the error handler goes on to the function in front, and at last to the request as a whole, and each of them asks again. A route without an `input()` has one function, and Hono asks once.
   */
  readonly mostErrors: number;
}

/** Hono throws in `input()`, before the schema sees the body. */
function withUnreadableBody(message: string): RequestKind {
  return {
    bodyOf: () => undefined,
    answer: () => {
      throw new Thrown(unreadableBody(message));
    },
    mostErrors: 2,
  };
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
    this.#rule = new StateRule(app.registrations, app.unread, (route) => this.#eachPath(route, obstacleOf(route, app.registrations)), this.#withoutHandler());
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

  /**
   * The requests that run code of the app and reach no handler, by what a reason calls them.
   * A body that `input()` refuses is not here: the framework answers it with a 400, and no code of the app runs.
   */
  #withoutHandler(): ReadonlyMap<string, Iterable<SymbolicRun>> {
    const { handlers } = this.#app;
    return new Map([
      ['a request whose body is no JSON', this.#pathsOf(withUnreadableBody('Malformed JSON in request body'))],
      ['a request with a content type that is no single one', this.#pathsOf(withUnreadableBody('Invalid Content-Type'))],
      ['a request to a path without a route', this.#pathsOf({ bodyOf: () => undefined, answer: (context) => handlers.answerNotFound(context), mostErrors: 1 })],
    ]);
  }

  /** @param obstacle why the handler is not followed. Then there is one path, which gives up. */
  #eachPath(route: Registration, obstacle: string | undefined): Generator<SymbolicRun> {
    return this.#pathsOf({
      // A refused route has its body too when that can be read, because the replay takes its requests from it.
      bodyOf: (request) => (route.input && route.method !== 'GET' ? { value: readInput(request, route.input) } : undefined),
      answer: (context) => {
        if (obstacle !== undefined) return refuse(obstacle);
        const answer = callHandler(route.handler, [context, nextHandler]);
        return answer instanceof Answer ? answer : refuse(`the handler gives something else than the answer of c.json()${route.line.describe()}`);
      },
      mostErrors: route.input ? 3 : 1,
    });
  }

  *#pathsOf(kind: RequestKind): Generator<SymbolicRun> {
    for (let decisions: Decisions | undefined = new Decisions(), count = 1; decisions; count += 1) {
      const execution: Execution = new Execution(this.#smt, decisions, this.#smt.int('now'));
      const database = new SymbolicDatabase(this.#app.schema, this.#smt, execution);
      const request = new SymbolicRequest(this.#smt);
      const status = executions.run(execution, () => this.#statusOf(execution, kind, () => new Context(database.tables(), kind.bodyOf(request), this.#app.handlers)));
      const judged = execution.judge(new Response(null, { status }));
      const ending = judged instanceof GaveUp || count < MOST_PATHS ? judged : new GaveUp(`the handler has more than ${MOST_PATHS} paths`);
      decisions = ending instanceof GaveUp ? undefined : execution.nextDecisions();
      yield new SymbolicRun(this.#smt, execution, database, request, ending);
    }
  }

  /** The status of the answer. The host undoes a request with 500 or more, and one that fails. */
  #statusOf(execution: Execution, kind: RequestKind, contextOf: () => Context): number {
    try {
      return this.#answer(execution, kind, contextOf())?.status ?? 500;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      execution.failed(error);
      return 500;
    } finally {
      execution.close();
    }
  }

  /** Gives nothing when the error handler throws each time that Hono asks it. */
  #answer(execution: Execution, { answer, mostErrors }: RequestKind, context: Context): Answer | undefined {
    let work = (): Answer => answer(context);
    for (let asked = 0; asked <= mostErrors; asked += 1) {
      try {
        return work();
      } catch (error) {
        if (!(error instanceof Thrown)) throw error;
        const { value } = error;
        // The run hears of the error first. Else an error handler that answers 500 for everything makes a request that is undone out of an error that nobody meant.
        execution.failed(value);
        work = () => this.#app.handlers.answerError(value, context);
      }
    }
    return undefined;
  }
}
