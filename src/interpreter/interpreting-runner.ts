import * as z from 'zod';
import { GaveUp, isLost } from '../check/ending.ts';
import { Decisions, Execution, executions, refuse } from '../check/execution.ts';
import type { FrontEnd, Route } from '../check/front-end.ts';
import { Refusal } from '../check/refusal.ts';
import type { AnyInvariant } from '../check/route-prover.ts';
import { SymbolicRequest } from '../check/symbolic-request.ts';
import { SymbolicRun } from '../check/symbolic-run.ts';
import type { Smt } from '../smt/smt.ts';
import { SymbolicDatabase } from '../store/symbolic/symbolic-database.ts';
import { ChainRun } from './chain-run.ts';
import type { Body } from './chain-run.ts';
import { chainOf, unroutedChainOf } from './chain.ts';
import type { Chain, Obstacle } from './chain.ts';
import { Context } from './context.ts';
import { readInput } from './input.ts';
import type { InterpretedApp } from './interpreted-app.ts';
import { moduleState } from './module-state.ts';
import { MiddlewareRegistration, RouteRegistration } from './registrations.ts';
import type { AnyRegistration, Entry, InputEntry } from './registrations.ts';
import { evaluateInvariant } from './rows.ts';
import { OtherCodeRan, StateRule } from './state-rule.ts';

/** The most paths that a route may have. `SymbolicRunner` stops there too. */
const MOST_PATHS = 256;

/** One kind of request: the functions that it meets, and what its body is for the `input()` among them. */
interface RequestKind {
  readonly chain: Chain | Obstacle;
  /** Gives nothing for a chain without an `input()`. */
  readonly bodyOf: (request: SymbolicRequest) => Body | undefined;
}

function inputIn(entries: readonly Entry[]): InputEntry | undefined {
  return entries.find((entry) => entry.kind === 'input');
}

/** A body that stands for every one that the schema allows. */
function acceptedBody(request: SymbolicRequest, { schema }: InputEntry): Body {
  return { kind: 'accepted', value: readInput(request, schema) };
}

/** The requests to a route whose body its `input()` accepts, or all of them when it has none. */
function requestsTo(route: RouteRegistration, all: readonly AnyRegistration[]): RequestKind {
  const chain = chainOf(route, all);
  const input = inputIn(chain.kind === 'chain' ? chain.entries : route.entries);
  if (!input) return { chain, bodyOf: () => undefined };
  // Such a request has no body, and the schema judges an empty value before the handler runs.
  if (route.method === 'GET') {
    const refused: Obstacle = { kind: 'obstacle', reason: `the interpreter does not follow a GET route with an input()${route.line.describe()}` };
    // When the chain is an obstacle itself, its reason stays.
    return { chain: chain.kind === 'chain' ? refused : chain, bodyOf: () => undefined };
  }
  // A refused route has its body too when that can be read, because the replay takes its requests from it.
  return { chain, bodyOf: (request) => acceptedBody(request, input) };
}

/** What `input()` can do with a body beside accepting it, by what a reason calls such a body. */
const OTHER_BODIES: ReadonlyMap<string, Body> = new Map<string, Body>([
  ['whose body is no JSON', { kind: 'unreadable', message: 'Malformed JSON in request body' }],
  ['with a content type that is no single one', { kind: 'unreadable', message: 'Invalid Content-Type' }],
  ['whose body its input() refuses', { kind: 'refused' }],
]);

/** An `input()` at the front of a route. More functions stand behind it. */
const INPUT_IN_FRONT: Chain = { kind: 'chain', entries: [{ kind: 'input', schema: z.object({}) }], behind: 'something' };

/** Interprets the functions that a request meets on symbolic values, once for each path through them. Node.js runs no code of the app. */
export class InterpretingRunner implements FrontEnd {
  readonly #smt: Smt;
  readonly #app: InterpretedApp;
  readonly #kinds: ReadonlyMap<RouteRegistration, RequestKind>;
  /** The functions that some request reached. */
  readonly #reached = new Set<Entry>();
  /** Whether a path was not followed to its end. Then the app is in doubt already, and a function that nobody reached can stand behind that end. */
  #hasLostPath = false;
  readonly #rule: StateRule<RouteRegistration>;

  /** It follows every path of every route once, so that each verdict knows whether the app has code that nobody followed. */
  constructor(smt: Smt, app: InterpretedApp) {
    this.#smt = smt;
    this.#app = app;
    const routes = app.registrations.filter((each) => each instanceof RouteRegistration);
    this.#kinds = new Map(routes.map((route) => [route, requestsTo(route, app.registrations)]));
    this.#rule = new StateRule(routes, app.unread, (route) => this.#pathsOf(this.#kindOf(route)), this.#others());
  }

  /** Each method and path once. The first of two registrations of the same one answers, or the route is UNKNOWN. */
  get routes(): readonly Route[] {
    return [...new Map(this.#kinds.keys().map((each) => [each.describe(), each])).values()].map(({ method, path }) => ({ method, path }));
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
    const route = this.#kinds.keys().find((each) => each.method === method && each.path === path);
    if (!route) throw new TypeError(`the app has no route ${method} ${path}`);
    const kind = this.#kindOf(route);
    // A route with one refused path is UNKNOWN, so the prover need not see the others.
    const refusal = this.#rule.refusalOf(route);
    yield* this.#pathsOf(refusal === undefined ? kind : { ...kind, chain: { kind: 'obstacle', reason: refusal } });
    const doubt = this.#rule.doubtAbout(route);
    if (refusal === undefined && doubt !== undefined) yield this.#pathBehind(doubt);
  }

  #kindOf(route: RouteRegistration): RequestKind {
    const kind = this.#kinds.get(route);
    if (!kind) throw new TypeError(`the app has no route ${route.describe()}`);
    return kind;
  }

  /** The path of a request that comes after code which nobody followed. Nothing is known of it, not even its body, so the solver finds it possible for every route. */
  #pathBehind(doubt: string): SymbolicRun {
    const execution = new Execution(this.#smt, new Decisions(), this.#smt.int('now'));
    return new SymbolicRun(this.#smt, execution, new SymbolicDatabase(this.#app.schema, this.#smt, execution), new SymbolicRequest(this.#smt), new OtherCodeRan(doubt));
  }

  /** The requests that run code of the app and get no verdict, by what a reason calls them, and then each function that no request reached. */
  *#others(): Generator<readonly [string, Iterable<SymbolicRun>]> {
    for (const [name, body] of OTHER_BODIES) {
      // The framework answers a refused body with a 400, and without a function in front of the `input()` no code of the app runs.
      if (body.kind === 'unreadable') yield [`a request ${name}`, this.#pathsOf({ chain: INPUT_IN_FRONT, bodyOf: () => body })];
      for (const [route, { chain }] of this.#kinds) {
        if (chain.kind === 'chain' && chain.entries[0]?.kind !== 'input' && inputIn(chain.entries)) yield [`a request to ${route.describe()} ${name}`, this.#pathsOf({ chain, bodyOf: () => body })];
      }
    }
    yield ['a request to a path without a route', this.#pathsOf({ chain: { kind: 'chain', entries: [], behind: 'nothing' }, bodyOf: () => undefined })];
    const { registrations } = this.#app;
    const middlewareByPath = new Map(registrations.filter((one) => one instanceof MiddlewareRegistration).map((one) => [one.path, one]));
    for (const each of middlewareByPath.values()) {
      yield [`a request to ${each.path} without a route`, this.#pathsOf({ chain: unroutedChainOf(each, registrations), bodyOf: () => undefined })];
    }
    if (!this.#hasLostPath) for (const registration of registrations) yield* this.#unreachedOf(registration);
  }

  /** The functions of one registration that no request reached, each of them alone, behind the `input()` that stands in front of it. */
  *#unreachedOf(registration: AnyRegistration): Generator<readonly [string, Iterable<SymbolicRun>]> {
    const { entries } = registration;
    const name = registration instanceof RouteRegistration ? `the function of ${registration.describe()}` : registration.describe();
    for (const [index, entry] of entries.entries()) {
      if (entry.kind === 'input' || this.#reached.has(entry)) continue;
      const input = inputIn(entries.slice(0, index));
      const chain: Chain = { kind: 'chain', entries: input ? [input, entry] : [entry], behind: 'nothing' };
      yield [`${name}, which no request reaches,`, this.#pathsOf({ chain, bodyOf: (request) => input && acceptedBody(request, input) })];
    }
  }

  *#pathsOf({ chain, bodyOf }: RequestKind): Generator<SymbolicRun> {
    for (let decisions: Decisions | undefined = new Decisions(), count = 1; decisions; count += 1) {
      const execution: Execution = new Execution(this.#smt, decisions, this.#smt.int('now'));
      const database = new SymbolicDatabase(this.#app.schema, this.#smt, execution);
      const request = new SymbolicRequest(this.#smt);
      const status = executions.run(execution, () =>
        this.#statusOf(execution, () => {
          const context = new Context(database.tables(), this.#app.handlers);
          const body = bodyOf(request);
          if (chain.kind === 'obstacle') return refuse(chain.reason);
          return new ChainRun(chain, body, context, this.#app.handlers, execution, this.#reached).answer()?.status;
        }),
      );
      const judged = execution.judge(new Response(null, { status }));
      const ending = judged instanceof GaveUp || count < MOST_PATHS ? judged : new GaveUp(`the handler has more than ${MOST_PATHS} paths`);
      this.#hasLostPath ||= isLost(ending);
      decisions = ending instanceof GaveUp ? undefined : execution.nextDecisions();
      yield new SymbolicRun(this.#smt, execution, database, request, ending);
    }
  }

  /** The status of the answer. The host undoes a request with 500 or more, and one that fails. */
  #statusOf(execution: Execution, work: () => number | undefined): number {
    try {
      return work() ?? 500;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      execution.failed(error);
      return 500;
    } finally {
      execution.close();
    }
  }
}
