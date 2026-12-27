import type { Callee } from './callee.ts';
import { contentsOf, holdsRows, isList, listOutsideOf, outsideOf } from './contents.ts';
import type { Contents } from './contents.ts';

/** Looks at the part of a call that the function reads. */
type Look = (receiver: unknown, parameters: readonly unknown[]) => Contents;

/** What a function changes that was there before the call. */
export type Changed = 'its receiver' | 'its first argument';

/** A built-in function that only moves values. */
export class MovingFunction {
  readonly changes: Changed | undefined;
  readonly #look: Look;

  constructor(changes: Changed | undefined, look: Look) {
    this.changes = changes;
    this.#look = look;
  }

  /** What stands in the part of a call that the function reads. It may be anything where the function does not look. */
  read({ receiver }: Callee, parameters: readonly unknown[]): Contents {
    return this.#look(receiver, parameters);
  }
}

/** The first look that is not plain. */
function together(...looks: readonly Look[]): Look {
  return (receiver, parameters) => {
    for (const look of looks) {
      const contents = look(receiver, parameters);
      if (contents !== 'plain') return contents;
    }
    return 'plain';
  };
}

const list: Look = (receiver) => listOutsideOf(receiver);
/** The parameters from `start` to `end` are places or counts, so the function reads them. */
const places = (start: number, end: number): Look => (_receiver, parameters) => contentsOf(parameters.slice(start, end));
const nothing: Look = () => 'plain';
const eachOutside: Look = (_receiver, parameters) => parameters.map(outsideOf).find((contents) => contents !== 'plain') ?? 'plain';
/** The rows of a table must not stand where the function takes a list apart. */
const noRows: Look = (receiver, parameters) => (holdsRows([receiver, ...parameters]) ? 'unknown value' : 'plain');

/** `Array.from(source)`. A list is read place by place. From anything else it takes parts that only a look in depth knows, and a function would get each element. */
const source: Look = (_receiver, [from, ...rest]) => contentsOf(isList(from) ? rest : [from, ...rest]);

/** `Object.fromEntries(entries)` makes a name of each key, so it reads the keys. */
const entries: Look = (_receiver, parameters) => {
  const [pairs] = parameters;
  return isList(pairs) && pairs.every(isList) ? contentsOf(pairs.map((pair) => pair[0])) : contentsOf(parameters);
};

/**
 * The built-in functions that run for real in a check run, also when their receiver or their arguments hold unknown values.
 * A function is on the list only when all of this is true:
 * - it puts each value that it gets into its result or into its receiver, and does nothing else with it. A function that compares, converts, sorts or hashes a value reads it, and is not here;
 * - what it does read is plain: which places the list has, and the numbers that name a place or a count;
 * - it changes nothing, or only what `changes` names;
 * - it calls no function that it gets. A setter or a getter of the app may run, because the checker follows it.
 */
export class MovingFunctions {
  readonly #functions = new Map<unknown, MovingFunction>();

  constructor() {
    this.#add(Array.prototype, undefined, list, ['entries', 'keys', 'toReversed', 'values']);
    this.#add(Array.prototype, undefined, together(list, places(0, 2)), ['at', 'slice', 'toSpliced']);
    this.#add(Array.prototype, undefined, together(list, places(0, 1)), ['with']);
    this.#add(Array.prototype, undefined, together(list, noRows), ['concat']);
    this.#add(Array.prototype, undefined, together(list, noRows, places(0, 1)), ['flat']);
    this.#add(Array.prototype, 'its receiver', list, ['pop', 'push', 'reverse', 'shift', 'unshift']);
    this.#add(Array.prototype, 'its receiver', together(list, places(0, 2)), ['splice']);
    this.#add(Array.prototype, 'its receiver', together(list, places(0, 3)), ['copyWithin']);
    this.#add(Array.prototype, 'its receiver', together(list, places(1, 3)), ['fill']);
    this.#add(Array, undefined, nothing, ['of']);
    this.#add(Array, undefined, source, ['from']);
    this.#add(Object, undefined, eachOutside, ['entries', 'getOwnPropertyNames', 'keys', 'values']);
    this.#add(Object, undefined, entries, ['fromEntries']);
    this.#add(Object, 'its first argument', eachOutside, ['assign']);
  }

  [Symbol.iterator](): Iterator<[unknown, MovingFunction]> {
    return this.#functions.entries();
  }

  #add<Home extends object>(home: Home, changes: Changed | undefined, look: Look, names: readonly (keyof Home)[]): void {
    for (const name of names) this.#functions.set(home[name], new MovingFunction(changes, look));
  }
}
