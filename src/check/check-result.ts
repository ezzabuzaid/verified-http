import type { Proved, Unknown, Violated } from './verdict.ts';

/** What the checker says about one route and one invariant. */
export type Finding =
  | { readonly invariant: string; readonly label: Proved['label'] }
  | { readonly invariant: string; readonly label: Unknown['label']; readonly reason: string }
  | {
      readonly invariant: string;
      readonly label: Violated['label'];
      /** The request and the rows that the solver found. */
      readonly counterexample: string;
      /** The real requests that broke the invariant. Undefined when the replay did not reach it within its depth. */
      readonly reachedBy: readonly string[] | undefined;
    };

/** One route, with one finding for each invariant, in the order of the invariants. */
export interface RouteResult {
  readonly method: string;
  readonly path: string;
  /** The number of paths through the handler that the checker followed. */
  readonly paths: number;
  readonly findings: readonly Finding[];
}

/** Real requests that were compared with something else, and those on which the two differ. */
export interface CrossCheck {
  readonly requests: number;
  readonly differences: readonly string[];
  readonly milliseconds: number;
}

/** What the checker found in one app. */
export interface CheckResult {
  readonly invariants: readonly string[];
  readonly routes: readonly RouteResult[];
  readonly proveMilliseconds: number;
  readonly replay: { readonly depth: number; readonly states: number; readonly requests: number; readonly milliseconds: number };
  /** Each route and invariant that the prover called PROVED and the replay broke. */
  readonly provedButBroken: readonly string[];
  /** The in-memory database against SQLite. */
  readonly sqlite: CrossCheck;
  /** The symbolic model against real requests: a difference is a request that the model does not allow. */
  readonly model: CrossCheck;
}
