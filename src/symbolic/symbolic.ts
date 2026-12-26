import { refuse } from '../check/execution.ts';
import type { Term } from '../smt/smt.ts';

/** A loop over rows. A value made inside it must not be used after it ends. */
export interface Scope {
  readonly closed: boolean;
}

/** Where the symbolic value stands in `left operator right`. */
export type Side = 'left' | 'right';

/**
 * A value that stands for every possible value at once.
 * A handler computes with it as with a number, a text or a date.
 */
export abstract class Symbolic {
  abstract readonly term: Term;
  abstract readonly scope: Scope | undefined;

  /** Applies `this operator other`, or `other operator this` when this value stands on the right. */
  abstract binary(operator: string, other: unknown, side: Side): Symbolic;

  toJSON(): string {
    return '<symbolic>';
  }

  /** JavaScript asks for a plain value when code that the checker did not rewrite uses this one. */
  [Symbol.toPrimitive](): never {
    return refuse('a symbolic value reached code that the checker cannot follow');
  }
}

export function joinScopes(left: Scope | undefined, right: unknown): Scope | undefined {
  return left ?? (right instanceof Symbolic ? right.scope : undefined);
}

/**
 * The one place where a symbolic value takes the place of a concrete one.
 * The types of an app say `number`; in a check run the value is a `Symbolic`.
 */
export function impersonate<Concrete>(symbolic: unknown): Concrete {
  return symbolic as Concrete;
}

export function describe(value: unknown): string {
  if (value instanceof Symbolic) return value.constructor.name;
  return value === null ? 'null' : typeof value;
}

/** Refuses a value that a loop over rows made, once that loop has ended. */
export function assertUsable(value: unknown): void {
  if (value instanceof Symbolic && value.scope?.closed) refuse('a value from inside a loop over rows was used after the loop');
}
