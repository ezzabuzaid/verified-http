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

/**
 * The checker's own object for a value of a handler. Gives nothing for a plain value.
 * Every place that asks "is this value symbolic?" asks here.
 */
export function asSymbolic(value: unknown): Symbolic | undefined {
  return value instanceof Symbolic ? value : undefined;
}

export function joinScopes(left: Scope | undefined, right: unknown): Scope | undefined {
  return left ?? asSymbolic(right)?.scope;
}

/**
 * The one place where a symbolic value takes the place of a concrete one.
 * The types of an app say `number`; in a check run the value is a `Symbolic`.
 */
export function impersonate<Concrete>(symbolic: unknown): Concrete {
  return symbolic as Concrete;
}

const symbolicRecords = new WeakSet<object>();

/**
 * The object of the checker for a row of a table or for the body of a request. Each of its values is right, but its names are not known:
 * a real body can leave an optional field out, and a real row can have its names in another order.
 */
export function symbolicRecord<Concrete>(entries: Iterable<readonly [string, unknown]>): Concrete {
  const record = Object.fromEntries(entries);
  symbolicRecords.add(record);
  return impersonate<Concrete>(record);
}

export function isSymbolicRecord(value: object): boolean {
  return symbolicRecords.has(value);
}

export function describe(value: unknown): string {
  const symbolic = asSymbolic(value);
  if (symbolic) return symbolic.constructor.name;
  return value === null ? 'null' : typeof value;
}

/** Refuses a value that a loop over rows made, once that loop has ended. */
export function assertUsable(value: unknown): void {
  if (asSymbolic(value)?.scope?.closed) refuse('a value from inside a loop over rows was used after the loop');
}
