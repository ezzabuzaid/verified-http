import { types } from 'node:util';
import { checkSessionOf } from '../app/check-session.ts';
import { SweptRows } from '../store/symbolic/swept-rows.ts';
import { asSymbolic, isSymbolicRecord } from '../symbolic/symbolic.ts';

/** What a value holds. `unreadable` means that the look cannot tell. */
export type Contents = 'plain' | 'unknown value' | 'function' | 'unreadable';

/** Whether an object itself is an unknown value: a value, a row or a body of the checker, or the rows of `where()`. Of a row and a body not even the names are known. */
function isUnknown(value: object): boolean {
  return asSymbolic(value) !== undefined || value instanceof SweptRows || isSymbolicRecord(value);
}

/** A look at more parts than this costs too much. */
const MOST_PARTS = 10_000;

const entriesOf = Map.prototype.entries;
const valuesOf = Set.prototype.values;

/** The error classes of JavaScript. */
export const errorClasses = [Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError, AggregateError] as const;

/** The prototypes of the objects whose parts are all their properties and entries. An object of any other class can hide something, such as a private field. */
const readable = new Set<unknown>([null, Object.prototype, Array.prototype, Map.prototype, Set.prototype, ...errorClasses.map((each) => each.prototype)]);

/** A date is not plain inside another value: many functions make a text of it, and that text depends on the time zone of the machine. */
export function isPlainDate(value: unknown): boolean {
  return types.isDate(value) && Reflect.getPrototypeOf(value) === Date.prototype && Reflect.ownKeys(value).length === 0;
}

/** The parts of an object. A getter counts as a function: a look must not run it. */
function partsOf(object: object): unknown[] {
  const parts: unknown[] = [];
  if (types.isMap(object)) for (const entry of Reflect.apply(entriesOf, object, [])) parts.push(...entry);
  if (types.isSet(object)) parts.push(...Reflect.apply(valuesOf, object, []));
  for (const key of Reflect.ownKeys(object)) {
    // Node.js gives each error a getter for its stack.
    if (key === 'stack' && types.isNativeError(object)) continue;
    const property = Reflect.getOwnPropertyDescriptor(object, key);
    parts.push(property?.get ?? property?.set ?? property?.value);
  }
  return parts;
}

/** Looks only at the outside of a value: whether all its parts are its own properties, whatever they hold. A text or a number has no part that is unknown. */
export function outsideOf(value: unknown): Contents {
  if (typeof value === 'function') return 'function';
  if (typeof value !== 'object' || value === null) return 'plain';
  if (types.isProxy(value)) return 'unreadable';
  if (isUnknown(value)) return 'unknown value';
  // In a check run `c.env` has one property more than in a real request.
  return readable.has(Reflect.getPrototypeOf(value)) && !checkSessionOf(value) ? 'plain' : 'unreadable';
}

/** Whether a value is a list of JavaScript itself. Its length is known, and its elements can be anything. */
export function isList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value) && !types.isProxy(value) && Reflect.getPrototypeOf(value) === Array.prototype;
}

/** Looks only at whether a value is a list. */
export function listOutsideOf(value: unknown): Contents {
  const outside = outsideOf(value);
  if (outside === 'plain' && !isList(value)) return 'unreadable';
  return outside;
}

/**
 * Whether a list has the rows of `where()` as an element, or a list in it has.
 * They are an iterator, in a real request too, and a function that takes lists apart leaves an iterator whole. The checker refuses it all the same, because it does not follow the rows inside another value.
 */
export function holdsRows(value: unknown): boolean {
  const seen = new Set<unknown>();
  const waiting: unknown[] = [value];
  while (waiting.length > 0) {
    const part = waiting.pop();
    if (part instanceof SweptRows) return true;
    if (!isList(part) || seen.has(part)) continue;
    seen.add(part);
    for (const each of part) waiting.push(each);
  }
  return false;
}

/**
 * Looks at a value in depth: at each property, each element and each entry, and at theirs.
 * It runs no code of the app. It stops at the first part that is not plain.
 */
export function contentsOf(value: unknown): Contents {
  const seen = new Set<object>();
  const waiting: unknown[] = [value];
  while (waiting.length > 0) {
    const part = waiting.pop();
    if (typeof part === 'function') return 'function';
    if (typeof part !== 'object' || part === null || seen.has(part)) continue;
    if (types.isProxy(part)) return 'unreadable';
    if (isUnknown(part)) return 'unknown value';
    if (!readable.has(Reflect.getPrototypeOf(part)) || seen.size === MOST_PARTS) return 'unreadable';
    seen.add(part);
    for (const each of partsOf(part)) waiting.push(each);
  }
  return 'plain';
}
