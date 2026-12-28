import { isPlainDate, outsideOf } from '../check/contents.ts';
import { executions, refuse } from '../check/execution.ts';
import { asSymbolic } from '../symbolic/symbolic.ts';
import type { Symbolic } from '../symbolic/symbolic.ts';
import { SymbolicBoolean } from '../symbolic/symbolic-boolean.ts';
import { SymbolicDate } from '../symbolic/symbolic-date.ts';
import { SymbolicFloat } from '../symbolic/symbolic-float.ts';
import { SymbolicInteger } from '../symbolic/symbolic-integer.ts';
import { SymbolicString } from '../symbolic/symbolic-string.ts';
import { Foreign } from './library.ts';
import { RequestValues } from './request-values.ts';
import type { Line } from './tree.ts';

// A value of the app is a plain JavaScript value, a real list or object, or an unknown value: one of the `Symbolic` classes.

/** What a condition is: known, or unknown. */
export type Condition = boolean | SymbolicBoolean;

/** A value that JavaScript can compute with and that runs no code of the app, as an object with a `valueOf` does. */
export type Primitive = number | string | boolean | null | undefined;

export function isPrimitive(value: unknown): value is Primitive {
  return value === null || ['number', 'string', 'boolean', 'undefined'].includes(typeof value);
}

/** A date whose moment is known. The date of `new Date(NaN)` has none. */
export function isKnownDate(value: unknown): value is Date {
  return isPlainDate(value) && !Number.isNaN(Number(value));
}

/** An object that JavaScript knows by its identity. A row, a body and the rows of `where()` are objects of the checker, and a real one can be the same object or another one. */
export function hasIdentity(value: unknown): boolean {
  return asSymbolic(value) === undefined && outsideOf(value) !== 'unknown value';
}

/** A value that a loop over rows made says nothing once that loop has ended. */
export function isOver(value: unknown): boolean {
  return asSymbolic(value)?.scope?.closed ?? false;
}

function typeOfUnknown(value: Symbolic): 'number' | 'string' | 'boolean' | 'object' {
  if (value instanceof SymbolicInteger || value instanceof SymbolicFloat) return 'number';
  if (value instanceof SymbolicString) return 'string';
  if (value instanceof SymbolicBoolean) return 'boolean';
  if (value instanceof SymbolicDate) return 'object';
  throw new TypeError(`the interpreter does not know the type of a ${value.constructor.name}`);
}

/** What `typeof` gives. */
export function typeOf(value: unknown): string {
  const unknown = asSymbolic(value);
  return unknown ? typeOfUnknown(unknown) : typeof value;
}

/** The kind of a value, as a reason names it. */
export function kindOf(value: unknown): string {
  if (isOver(value)) return 'a value from inside a loop over rows, after the loop';
  if (value instanceof SymbolicInteger) return 'an unknown whole number';
  if (value instanceof SymbolicFloat) return 'an unknown decimal number';
  if (value instanceof SymbolicString) return 'an unknown text';
  if (value instanceof SymbolicDate) return 'an unknown date';
  if (value instanceof SymbolicBoolean) return value.oneWay ? 'a statement about every row or some row' : 'an unknown boolean';
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'number') return `the number ${value}`;
  if (typeof value === 'string') return 'a text';
  if (isKnownDate(value)) return 'a known date';
  return typeof value === 'object' ? 'an object' : `a ${typeof value}`;
}

/** The app computes with a value here. Code that belongs to no open run may not use an unknown one, and nobody may use a value from outside the app, or `c.var` as a whole. */
export function use(value: unknown, line: Line): void {
  if (value instanceof Foreign || value instanceof RequestValues) value.refuseUse(line);
  if (asSymbolic(value)) executions.useValue();
}

/** The condition that JavaScript makes of a value in an `if`. It takes no decision. Gives nothing when there is no model. */
export function conditionOf(value: unknown): Condition | undefined {
  if (isOver(value)) return undefined;
  if (value instanceof SymbolicBoolean) return value;
  if (value instanceof SymbolicInteger) return asCondition(value.binary('!==', 0, 'left'));
  // NaN is not above and not below 0, and JavaScript takes it for false. `!==` would take it for true.
  if (value instanceof SymbolicFloat) {
    const isBelow = asCondition(value.binary('<', 0, 'left'));
    const isAbove = value.binary('>', 0, 'left');
    return asCondition(isBelow.or(isAbove));
  }
  if (value instanceof SymbolicString) return asCondition(value.binary('!==', '', 'left'));
  if (value instanceof SymbolicDate) return true;
  return asSymbolic(value) ? undefined : Boolean(value);
}

/** What a comparison with an unknown value gave. */
export function asCondition(value: unknown): SymbolicBoolean {
  if (value instanceof SymbolicBoolean) return value;
  throw new TypeError('a comparison of an unknown value gave no condition');
}

/**
 * Whether JavaScript takes a value for true. It is the one place where the interpreter decides: an unknown condition gets one answer on this path and the other answer on a later one.
 * The opposite of a statement about every row is not the opposite statement, so nothing can decide it.
 */
export function truth(value: unknown, line: Line): boolean {
  use(value, line);
  const condition = conditionOf(value);
  if (typeof condition === 'boolean') return condition;
  if (condition === undefined || condition.oneWay) return refuse(`the interpreter has no model for a condition on ${kindOf(value)}${line.describe()}`);
  return executions.open('a condition').decide(condition.term);
}
