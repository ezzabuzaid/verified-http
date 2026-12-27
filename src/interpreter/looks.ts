import { types } from 'node:util';
import { contentsOf, holdsRows, isList, isPlainDate, listOutsideOf, outsideOf } from '../check/contents.ts';
import type { Contents } from '../check/contents.ts';
import { holdsForeign } from './library.ts';

// A look at the parts of a call that a function of JavaScript reads. A look only reads, and it runs no code of the app.

/** Why a function of JavaScript may not get what stands in a call. */
export type Obstacle = Exclude<Contents, 'plain'> | 'too large';

/** Gives nothing when everything that the function reads is known. */
export type Look = (receiver: unknown, values: readonly unknown[]) => Obstacle | undefined;

/** The most parts that a function may go through, and the most characters that it may give. A list that holds one list twice, again and again, soon has more parts than the host can go through. */
export const MOST_PARTS = 1_000_000;

/** The longest list that a function may make. */
export const LONGEST_LIST = 10_000;

const arrayIterator: unknown = Reflect.getPrototypeOf([].values());

/** What `entries()`, `keys()` and `values()` of a list, a set or a map give. */
export function isIterator(value: unknown): value is IterableIterator<unknown> {
  if (typeof value !== 'object' || value === null || types.isProxy(value)) return false;
  return types.isMapIterator(value) || types.isSetIterator(value) || Reflect.getPrototypeOf(value) === arrayIterator;
}

/** The parts of a list, a map, a set or an object, whose values are its own. */
export function partsOf(object: object): readonly unknown[] {
  if (types.isMap(object)) return [...Map.prototype.entries.call(object)].flat();
  if (types.isSet(object)) return [...Set.prototype.values.call(object)];
  return Reflect.ownKeys(object).map((key) => Reflect.getOwnPropertyDescriptor(object, key)?.value);
}

/** How many parts a function meets that goes through a value in depth. A part that stands in two places counts twice, and a character of a text is a part. */
function weightOf(value: unknown, known: Map<object, number>): number {
  if (typeof value === 'string') return 1 + value.length;
  if (typeof value !== 'object' || value === null || outsideOf(value) !== 'plain') return 1;
  const before = known.get(value);
  if (before !== undefined) return before;
  // A value that holds itself is met here again.
  known.set(value, 1);
  const weight = partsOf(value).reduce<number>((sum, part) => sum + weightOf(part, known), 1);
  known.set(value, weight);
  return weight;
}

function isTooLarge(value: unknown): boolean {
  return weightOf(value, new Map()) > MOST_PARTS;
}

/** Whether an error stands in a plain value. Its stack, and the words of some errors, tell of the code around it: of the interpreter, and not of the app. */
function holdsError(value: unknown): boolean {
  const seen = new Set<unknown>();
  const waiting: unknown[] = [value];
  while (waiting.length > 0) {
    const part = waiting.pop();
    if (typeof part !== 'object' || part === null || seen.has(part)) continue;
    if (types.isNativeError(part)) return true;
    seen.add(part);
    for (const each of partsOf(part)) waiting.push(each);
  }
  return false;
}

function obstacle(contents: Contents): Obstacle | undefined {
  return contents === 'plain' ? undefined : contents;
}

function plainObstacle(value: unknown): Obstacle | undefined {
  const contents = obstacle(contentsOf(value));
  if (contents) return contents;
  if (holdsError(value)) return 'unreadable';
  return isTooLarge(value) ? 'too large' : undefined;
}

/** The first obstacle of several looks. */
export function together(...looks: readonly Look[]): Look {
  return (receiver, values) => {
    for (const look of looks) {
      const found = look(receiver, values);
      if (found) return found;
    }
    return undefined;
  };
}

/** The function never uses its receiver, as `Math.max` does not. */
export const plainValues: Look = (_receiver, values) => plainObstacle(values);
export const plainCall: Look = (receiver, values) => plainObstacle([receiver, values]);
/** A date is the receiver of its own methods, and never plain inside another value. */
export const plainDateCall: Look = (receiver, values) => (isPlainDate(receiver) ? plainObstacle(values) : 'unreadable');

/** The length of a new list, when the code gives it as a number. */
function isLongList(length: unknown): boolean {
  return typeof length === 'number' && length > LONGEST_LIST;
}

/** `new Array(5)` makes a list with 5 places. */
export const newList: Look = (receiver, values) => plainValues(receiver, values) ?? (values.length === 1 && isLongList(values[0]) ? 'too large' : undefined);

export const nothing: Look = () => undefined;
export const list: Look = (receiver) => obstacle(listOutsideOf(receiver));

/** The values from `start` to `end` are places or counts, so the function reads them. */
export function places(start: number, end: number): Look {
  return (_receiver, values) => plainObstacle(values.slice(start, end));
}

/** The rows of a table, or a value of a library, must not stand where the function takes a list apart. */
export const noRows: Look = (receiver, values) => {
  if (holdsForeign([receiver, ...values])) return 'unreadable';
  return holdsRows([receiver, ...values]) ? 'unknown value' : undefined;
};

/** The function goes through the lists inside its receiver. */
export const lightReceiver: Look = (receiver) => (isTooLarge(receiver) ? 'too large' : undefined);

/** Whether a function that reads each property would run a getter. */
function hasGetter(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  return Object.values(Object.getOwnPropertyDescriptors(value)).some(({ enumerable, get, set }) => enumerable === true && (get !== undefined || set !== undefined));
}

function outside(value: unknown): Obstacle | undefined {
  return obstacle(outsideOf(value)) ?? (hasGetter(value) ? 'function' : undefined);
}

/** The function reads which properties each value has, and not what is in them. */
export const eachOutside: Look = (_receiver, values) => {
  for (const value of values) {
    const found = outside(value);
    if (found) return found;
  }
  return undefined;
};

/** `Array.from(source)`. It reads a list place by place, and an iterator step by step. From anything else it takes parts that only a look in depth knows. */
export const source: Look = (_receiver, [from, ...rest]) => {
  if (isList(from) || isIterator(from)) return plainObstacle(rest);
  const found = plainObstacle([from, ...rest]);
  if (found) return found;
  return typeof from === 'object' && from !== null && isLongList(Reflect.getOwnPropertyDescriptor(from, 'length')?.value) ? 'too large' : undefined;
};

/** `Object.fromEntries(entries)` makes a name of each key, so it reads the keys. */
export const entries: Look = (_receiver, values) => {
  const [pairs] = values;
  return plainObstacle(isList(pairs) && pairs.every(isList) ? pairs.map((pair) => pair[0]) : values);
};

/** `new Error(message, options)`. It makes a text of the message, and it moves the cause, whatever that is. */
export const message: Look = (_receiver, [words, options]) => plainObstacle(words) ?? outside(options);

/** `new AggregateError(errors, message, options)`. It moves the errors. */
export const errorsAndMessage: Look = (receiver, [errors, ...rest]) => (isList(errors) ? undefined : plainObstacle(errors)) ?? message(receiver, rest);
