import { meetingOf } from './paths.ts';
import type { Meeting } from './paths.ts';
import { isEnd, MiddlewareRegistration } from './registrations.ts';
import type { AnyRegistration, Entry, RouteRegistration } from './registrations.ts';

/** The functions that Hono calls for one kind of request, one inside the `next()` of the other, up to the first one that cannot go on. */
export interface Chain {
  readonly kind: 'chain';
  readonly entries: readonly Entry[];
  /** Whether the request meets more functions, which nobody calls. Hono counts them. */
  readonly behind: 'nothing' | 'something' | 'perhaps something';
}

/** Why the interpreter does not say which functions a request meets. */
export interface Obstacle {
  readonly kind: 'obstacle';
  readonly reason: string;
}

/** Collects the functions of one kind of request, in the order of the file. */
class ChainBuilder {
  readonly #entries: Entry[] = [];
  #behind: Chain['behind'] = 'nothing';

  /** Whether no request comes past the functions so far. */
  get hasEnded(): boolean {
    const last = this.#entries.at(-1);
    return last !== undefined && isEnd(last);
  }

  add({ entries }: AnyRegistration): void {
    for (const entry of entries) {
      if (this.hasEnded) this.#behind = 'something';
      else this.#entries.push(entry);
    }
  }

  /** The chain has ended, and this call stands behind it. */
  addBehind(meeting: Meeting): void {
    if (meeting === 'always') this.#behind = 'something';
    else if (meeting !== 'never' && this.#behind === 'nothing') this.#behind = 'perhaps something';
  }

  end(): Chain {
    return { kind: 'chain', entries: this.#entries, behind: this.#behind };
  }
}

function obstacle(reason: string): Obstacle {
  return { kind: 'obstacle', reason };
}

function cannotTell(request: string, middleware: AnyRegistration): Obstacle {
  return obstacle(`a request to ${request} can meet ${middleware.describe()}${middleware.line.describe()} or not, and the interpreter does not follow which`);
}

/**
 * The chain of a request to a route: every function that always meets it, in the order of the file.
 * Another route in front answers the requests that it meets when one of its functions cannot go on. Its own verdict is about them, so this one is about the others, and there must be some: a bug that no request comes to is none.
 * When it meets every request to this route, no request reaches this one, and its verdict is the one of whoever answers.
 */
export function chainOf(route: RouteRegistration, all: readonly AnyRegistration[]): Chain | Obstacle {
  const chain = new ChainBuilder();
  const place = all.indexOf(route);
  for (const [index, each] of all.entries()) {
    if (each === route) {
      if (chain.hasEnded) chain.addBehind('always');
      else chain.add(each);
      continue;
    }
    if (!(each instanceof MiddlewareRegistration) && each.method !== route.method) continue;
    const meeting = meetingOf(each.path, route.path);
    if (meeting === 'never') continue;
    if (chain.hasEnded) {
      chain.addBehind(meeting);
    } else if (each instanceof MiddlewareRegistration) {
      if (meeting !== 'always') return cannotTell(`${route.describe()}${route.line.describe()}`, each);
      chain.add(each);
    } else {
      if (index > place || !each.isEnd || meeting === 'unknown') {
        const [first, second] = index > place ? [route, each] : [each, route];
        return obstacle(`a request can match ${first.describe()}${first.line.describe()} and ${second.describe()}${second.line.describe()}, and the interpreter does not follow which of them answers`);
      }
      if (meeting === 'always') chain.add(each);
    }
  }
  return chain.end();
}

/**
 * The chain of a request that no route takes, to a path of a middleware.
 * A second middleware can meet a part of these requests. When this one meets every request of the second one, the chain of the second one is about that part.
 */
export function unroutedChainOf(middleware: MiddlewareRegistration, all: readonly AnyRegistration[]): Chain | Obstacle {
  const chain = new ChainBuilder();
  for (const each of all) {
    if (!(each instanceof MiddlewareRegistration)) continue;
    const meeting = meetingOf(each.path, middleware.path);
    if (meeting === 'never') continue;
    if (chain.hasEnded) chain.addBehind(meeting);
    else if (meeting === 'always') chain.add(each);
    else if (meetingOf(middleware.path, each.path) !== 'always') return cannotTell(`${middleware.path}${middleware.line.describe()}`, each);
  }
  return chain.end();
}
