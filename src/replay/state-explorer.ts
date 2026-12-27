import { executions } from '../check/execution.ts';
import { replayBudget } from '../check/manual-clock.ts';
import type { ManualClock } from '../check/manual-clock.ts';
import { Refusal } from '../check/refusal.ts';
import type { AnyInvariant } from '../check/route-prover.ts';
import type { Route } from '../check/symbolic-runner.ts';
import { Deadline } from '../host/deadline.ts';
import { jsonRequest } from '../host/json-request.ts';
import { TransactionalHost } from '../host/transactional-host.ts';
import type { RequestTarget } from '../host/transactional-host.ts';
import type { ConcreteDatabase } from '../store/table.ts';

/** One real request: a route and a body. */
export class Action {
  readonly route: Route;
  readonly body: Readonly<Record<string, unknown>>;

  constructor(route: Route, body: Readonly<Record<string, unknown>>) {
    this.route = route;
    this.body = body;
  }

  get label(): string {
    return `${this.route.method} ${this.route.path} ${JSON.stringify(this.body)}`;
  }
}

/** One step that really happened: a database, a request at a time, the answer, and the database after it. */
export class Transition {
  readonly before: string;
  readonly action: Action;
  readonly clock: number;
  readonly status: number;
  readonly after: string;

  constructor(before: string, action: Action, clock: number, status: number, after: string) {
    this.before = before;
    this.action = action;
    this.clock = clock;
    this.status = status;
    this.after = after;
  }
}

/** What a search found. */
export class Exploration {
  /** The shortest sequence of requests that breaks an invariant, under the key `route|invariant`. */
  readonly witnesses: ReadonlyMap<string, readonly Action[]>;
  /** The invariants that failed on some database, each with the first reason. */
  readonly notJudged: ReadonlyMap<string, string>;
  readonly transitions: readonly Transition[];
  readonly states: number;

  constructor(witnesses: ReadonlyMap<string, readonly Action[]>, notJudged: ReadonlyMap<string, string>, transitions: readonly Transition[], states: number) {
    this.witnesses = witnesses;
    this.notJudged = notJudged;
    this.transitions = transitions;
    this.states = states;
  }

  witness(route: Route, invariant: string): readonly Action[] | undefined {
    return this.witnesses.get(`${route.method} ${route.path}|${invariant}`);
  }
}

/**
 * A bounded model checker: it sends real requests to a real database, in every order, up to a depth.
 * It visits each database state once. The first sequence that reaches a broken invariant is the shortest one.
 */
export class StateExplorer {
  readonly #host: TransactionalHost;
  readonly #database: ConcreteDatabase;
  readonly #invariants: Readonly<Record<string, AnyInvariant>>;
  readonly #clock: ManualClock;

  constructor(app: RequestTarget, database: ConcreteDatabase, invariants: Readonly<Record<string, AnyInvariant>>, clock: ManualClock) {
    this.#host = new TransactionalHost(app, database, new Deadline(50));
    this.#database = database;
    this.#invariants = invariants;
    this.#clock = clock;
  }

  async explore(actions: readonly Action[], depth: number): Promise<Exploration> {
    const witnesses = new Map<string, readonly Action[]>();
    const notJudged = new Map<string, string>();
    const transitions: Transition[] = [];
    const start = this.#database.snapshot();
    const seen = new Set([start]);
    let frontier: { readonly snapshot: string; readonly trace: readonly Action[] }[] = [{ snapshot: start, trace: [] }];
    for (let step = 1; step <= depth; step += 1) {
      const next: typeof frontier = [];
      for (const state of frontier) {
        for (const action of actions) {
          const clock = step * 1_000;
          const { status, after } = await this.#send(state.snapshot, action, clock);
          transitions.push(new Transition(state.snapshot, action, clock, status, after));
          const trace = [...state.trace, action];
          const broken = this.#broken(notJudged);
          for (const invariant of broken) {
            const key = `${action.route.method} ${action.route.path}|${invariant}`;
            if (!witnesses.has(key)) witnesses.set(key, trace);
          }
          if (broken.length === 0 && !seen.has(after)) {
            seen.add(after);
            next.push({ snapshot: after, trace });
          }
        }
      }
      frontier = next;
    }
    this.#database.restore(start);
    return new Exploration(witnesses, notJudged, transitions, seen.size);
  }

  async #send(snapshot: string, action: Action, clock: number): Promise<{ status: number; after: string }> {
    this.#database.restore(snapshot);
    this.#clock.set(clock);
    replayBudget.refill();
    const response = await this.#host.request(action.route.path, jsonRequest(action.route.method, action.body));
    return { status: response.status, after: this.#database.snapshot() };
  }

  /** The invariants that the database breaks now. One that fails says nothing about the database, so it is noted and never counts as broken. */
  #broken(notJudged: Map<string, string>): string[] {
    const view = this.#database.view();
    const broken: string[] = [];
    for (const [name, invariant] of Object.entries(this.#invariants)) {
      try {
        if (!executions.evaluate(() => invariant(view))) broken.push(name);
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        if (!notJudged.has(name)) notJudged.set(name, error.message);
      }
    }
    return broken;
  }
}
