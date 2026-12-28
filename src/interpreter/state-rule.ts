import { GaveUp, isLost, Unexplained } from '../check/ending.ts';
import type { SymbolicRun } from '../check/symbolic-run.ts';
import { moduleState } from './module-state.ts';
import type { StateItem } from './module-state.ts';
import type { UnreadFunction } from './tree.ts';

/**
 * The way through a route that nobody followed: some other code of the app ran before, and it changed what the route uses.
 * The prover holds back a proof for it, as for every path without a known end. A bug that another path shows is still a bug.
 */
export class OtherCodeRan extends Unexplained {
  readonly #reason: string;

  constructor(reason: string) {
    super(reason, 'ended the handler');
    this.#reason = reason;
  }

  override get reason(): string {
    return this.#reason;
  }
}

/** A route, as a reason names it. */
interface FollowedRoute {
  describe(): string;
}

/**
 * Says whether the app has code that the checker did not follow. When it has, no route of the app is PROVED.
 * JavaScript has no wall between the functions of one process. Such code can change a variable of a module, the app object (`app.onError(…)`), a function of JavaScript (`Math.max = …`) or a schema of zod, and it can do so
 * behind the point where the checker stopped, where no path goes. So a list of what was seen is never enough: the app is known only when each function was read, each path of each route and of each request that reaches no handler was followed to an end that the app meant, and no path wrote.
 */
export class StateRule<Followed extends FollowedRoute> {
  /** Who was seen to change an item. */
  readonly #writers = new Map<StateItem, string>();
  /** The first code that the checker did not follow. A write to the state of a module ends its path, so it is here too. */
  #doubt: string | undefined;
  readonly #reads = new Map<Followed, Set<StateItem>>();
  /** Why a route is UNKNOWN by itself. */
  readonly #refused = new Map<Followed, string>();

  /**
   * @param pathsOf follows a route path by path. The solver is not asked, so a path that no request can take counts too.
   * @param others the paths of all other requests and functions, by what a reason calls them. No verdict is about them, and they run code of the app too. They are asked for after the routes.
   */
  constructor(routes: readonly Followed[], unread: readonly UnreadFunction[], pathsOf: (route: Followed) => Iterable<SymbolicRun>, others: Iterable<readonly [string, Iterable<SymbolicRun>]>) {
    const [first] = unread;
    if (first) this.#doubt = `the interpreter does not read a function of the app, because ${first.reason}`;
    for (const route of routes) {
      const reads = new Set<StateItem>();
      this.#reads.set(route, reads);
      for (const run of pathsOf(route)) {
        for (const item of moduleState.accessOf(run.execution).reads) reads.add(item);
        if (run.ending instanceof GaveUp) this.#refused.set(route, run.ending.reason);
        this.#add(route.describe(), run);
      }
    }
    for (const [request, runs] of others) for (const run of runs) this.#add(request, run);
  }

  /** @param request who ran, as a reason names it */
  #add(request: string, { execution, ending }: SymbolicRun): void {
    for (const item of moduleState.accessOf(execution).writes) if (!this.#writers.has(item)) this.#writers.set(item, request);
    if (isLost(ending)) this.#doubt ??= `the interpreter does not follow ${request} to its end, because ${ending.reason}`;
  }

  /** Why the interpreter does not follow a route itself. */
  refusalOf(route: Followed): string | undefined {
    return this.#refused.get(route);
  }

  /** Why no route of the app can be PROVED, as the reason of this one: with the state of a module that it reads. Gives nothing for an app that was followed as a whole. */
  doubtAbout(route: Followed): string | undefined {
    if (this.#doubt === undefined) return undefined;
    const reads = this.#reads.get(route) ?? [];
    const written = this.#seenChange(reads);
    const why = written === undefined ? (this.#unseenChange(reads) ?? this.#doubt) : `${written}: ${this.#doubt}`;
    return `${why}, and code that the checker did not follow can change what every route of the app uses`;
  }

  /** Why the result of an invariant that reads these items is not known. A request can change them, and the prover would go on with what the load left. */
  reasonAgainstReads(reads: Iterable<StateItem>): string | undefined {
    return this.#seenChange(reads) ?? this.#unseenChange(reads);
  }

  /** The first of the items that some route was seen to change. */
  #seenChange(reads: Iterable<StateItem>): string | undefined {
    for (const item of reads) {
      const writer = this.#writers.get(item);
      if (writer !== undefined) return `it reads ${item.describe()}, and ${writer} changes that`;
    }
    return undefined;
  }

  /** The first of the items, when code that nobody followed can change it. */
  #unseenChange([item]: Iterable<StateItem>): string | undefined {
    return item && this.#doubt !== undefined ? `it reads ${item.describe()}, and nothing shows that no request changes that: ${this.#doubt}` : undefined;
  }
}
