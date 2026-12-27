import type { SymbolicRun } from './symbolic-run.ts';

export interface Route {
  readonly method: string;
  readonly path: string;
}

/** The part of the checker that learns what a handler does. */
export interface FrontEnd {
  /** One finished run for each path through the handler of a route. A run that gave up is the last one. */
  paths(route: Route): AsyncIterable<SymbolicRun>;
}
