import type * as z from 'zod';
import type { Route } from '../check/front-end.ts';
import type { Role } from './calls.ts';
import { treeOf } from './functions.ts';
import type { AppFunction } from './functions.ts';
import type { Line } from './tree.ts';

/** The `input(schema)` of a route. Hono calls it as it calls every other function of the route. */
export interface InputEntry {
  readonly kind: 'input';
  readonly schema: z.ZodType;
}

/** One function that Hono calls for a request, with the context and with a `next` of its own. */
export interface FunctionEntry {
  readonly kind: 'function';
  /** The function with the variables around it: two routes can have the same code and other variables. */
  readonly called: AppFunction;
  readonly role: Extract<Role, 'handler' | 'middleware'>;
  /** Whether the function can get its `next`. One that cannot ends the chain. */
  readonly takesNext: boolean;
  /** Where the app registers it. */
  readonly line: Line;
}

export type Entry = InputEntry | FunctionEntry;

/** Whether a function can get the second value that Hono calls it with. Nobody knows it of a function that the reader could not read. */
function canTakeNext(called: AppFunction): boolean {
  const tree = treeOf(called);
  return tree === undefined || tree.kind === 'unread' || tree.parameters.length > 1 || tree.rest !== undefined;
}

/**
 * A function of the app at its place in a call such as `app.post(path, first, last)`.
 * For Hono each of them is a middleware. The handler is the one that has to answer: the last function of a route, when it cannot get `next`.
 */
export function entryOf(called: AppFunction, place: 'last of a route' | 'elsewhere', line: Line): FunctionEntry {
  const takesNext = canTakeNext(called);
  return { kind: 'function', called, role: place === 'last of a route' && !takesNext ? 'handler' : 'middleware', takesNext, line };
}

/** Whether no request comes past an entry. */
export function isEnd(entry: Entry): boolean {
  return entry.kind === 'function' && !entry.takesNext;
}

/** One call that adds functions to the app. They stand beside each other in the chain of a request, so it meets all of them or none. */
abstract class Registration {
  /** With "/" at its start, as `mergePath` of Hono gives it. */
  readonly path: string;
  /** In the order in which Hono calls them. */
  readonly entries: readonly Entry[];
  readonly line: Line;

  constructor(path: string, entries: readonly Entry[], line: Line) {
    this.path = path;
    this.entries = entries;
    this.line = line;
  }

  /** What a reason calls it. */
  abstract describe(): string;
}

/** One call such as `app.post(path, middleware, input(…), handler)`. */
export class RouteRegistration extends Registration implements Route {
  readonly method: string;

  constructor({ method, path }: Route, entries: readonly Entry[], line: Line) {
    super(path, entries, line);
    this.method = method;
  }

  describe(): string {
    return `${this.method} ${this.path}`;
  }

  /** Whether each request that meets the route ends in it. */
  get isEnd(): boolean {
    return this.entries.some(isEnd);
  }
}

/** One call such as `app.use(path, middleware)`. It meets the requests of every method. */
export class MiddlewareRegistration extends Registration {
  describe(): string {
    return `the middleware of ${this.path}`;
  }
}

export type AnyRegistration = RouteRegistration | MiddlewareRegistration;
