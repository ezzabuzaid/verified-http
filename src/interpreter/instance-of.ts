import { HTTPException } from 'hono/http-exception';
import { errorClasses, isPlainDate, outsideOf } from '../check/contents.ts';
import { refuse } from '../check/execution.ts';
import { StoreRejection } from '../store/table.ts';
import type { Line } from './tree.ts';
import { kindOf, use } from './values.ts';

type ErrorClass = abstract new (...values: never) => Error;

/** The classes that may stand behind `instanceof`. */
const classes: ReadonlySet<unknown> = new Set<ErrorClass>([...errorClasses, HTTPException]);

/** The prototypes of the errors that a real request gets as errors of the same class. A library can have a class of its own, and its errors are not here. */
const errorPrototypes: ReadonlySet<unknown> = new Set([...errorClasses, HTTPException, StoreRejection].map((each) => each.prototype));

function isClass(value: unknown): value is ErrorClass {
  return classes.has(value);
}

/** Whether a real request has a value with the same prototypes here. An unknown value and an object of the checker, such as a table, have others, and `outsideOf` calls neither plain. */
function hasRealClass(value: unknown): boolean {
  // JavaScript asks only an object for its class. No function is an error, and neither is a class of errors itself.
  if (typeof value !== 'object' || value === null) return true;
  if (Error.isError(value)) return errorPrototypes.has(Reflect.getPrototypeOf(value));
  return outsideOf(value) === 'plain' || isPlainDate(value);
}

/** `value instanceof type`. */
export function isInstance(value: unknown, type: unknown, line: Line): boolean {
  use(value, line);
  use(type, line);
  if (!isClass(type)) return refuse(`the interpreter follows "instanceof" only with a class of errors or HTTPException on its right side, and not with ${kindOf(type)}${line.describe()}`);
  if (!hasRealClass(value)) return refuse(`the interpreter does not know the class of ${kindOf(value)}${line.describe()}`);
  return value instanceof type;
}
