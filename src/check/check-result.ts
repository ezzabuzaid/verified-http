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
      /** The invariants that the checker cannot read, so it did not assume them before the request. One of them can rule the counterexample out. */
      readonly notAssumed: readonly string[];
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

/** Real requests that were put to the symbolic model. Each is in one of the three groups. */
export interface ModelCheck {
  readonly allowed: number;
  /** The requests that the model does not allow. */
  readonly differences: readonly string[];
  /** The requests for which the solver stopped without an answer. They say nothing about the model. */
  readonly undecided: number;
  readonly milliseconds: number;
}

/** The end of a check that the clock stopped. It has no routes and no verdicts, because such a run says nothing about the app. */
export class InterruptedCheck {
  readonly cause: string;

  constructor(cause: string) {
    this.cause = cause;
  }

  describe(): string {
    return `the machine was too slow, or something hung. This run says nothing about the app, so run the check again (${this.cause})`;
  }
}

/** What the checker found in one app. */
export interface CheckResult {
  readonly invariants: readonly string[];
  readonly routes: readonly RouteResult[];
  readonly proveMilliseconds: number;
  readonly replay: { readonly depth: number; readonly states: number; readonly requests: number; readonly milliseconds: number };
  /** Each invariant that failed in the replay, with the reason. On such a database the replay cannot say whether a request broke it. */
  readonly notJudged: readonly { readonly invariant: string; readonly reason: string }[];
  /** Each route and invariant that the prover called PROVED and the replay broke. */
  readonly provedButBroken: readonly string[];
  /** The in-memory database against SQLite. */
  readonly sqlite: CrossCheck;
  /** The symbolic model against real requests. */
  readonly model: ModelCheck;
}
