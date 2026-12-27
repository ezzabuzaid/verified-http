/**
 * What a function reads in one result of its callback:
 * - `a condition`: whether it counts as true;
 * - `an order`: whether it is below, above or equal to 0;
 * - `a list`: whether it is a list, and then its elements, but not what they are.
 */
export type Reading = 'a condition' | 'an order' | 'a list';

/** A built-in function of a list that puts each result of its callback into its own result, or drops it. It never reads one. */
export class PassingFunction {}

/** A built-in function of a list that reads each result of its callback, so the run must decide a result that is not known. */
export class DecidingFunction {
  readonly reads: Reading;
  readonly changesReceiver: boolean;

  constructor(reads: Reading, changesReceiver: boolean) {
    this.reads = reads;
    this.changesReceiver = changesReceiver;
  }
}

export type CallbackFunction = PassingFunction | DecidingFunction;

/**
 * The built-in functions that call a function of the app with the elements of a list.
 * JavaScript itself runs each of them. It never looks at the elements, and the callback is code of the app, so the checker follows what it does with them.
 * What the decisions cost, for a list of n elements whose results are not known: `some`, `every`, `find`, `findIndex`, `findLast` and `findLastIndex` stop at the first answer, so they take up to n + 1 paths.
 * `filter` asks about each element, so it takes up to 2 to the power of n. `sort` and `toSorted` take at least one path for each order that the elements can have, which is n! and more with ties.
 * `flatMap` takes no path: it only asks whether a result is a list, and the checker knows that or refuses.
 */
export class CallbackFunctions {
  readonly #functions = new Map<unknown, CallbackFunction>();

  constructor() {
    this.#add(['forEach', 'map', 'reduce', 'reduceRight'], new PassingFunction());
    this.#add(['every', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'some'], new DecidingFunction('a condition', false));
    this.#add(['flatMap'], new DecidingFunction('a list', false));
    this.#add(['toSorted'], new DecidingFunction('an order', false));
    this.#add(['sort'], new DecidingFunction('an order', true));
  }

  [Symbol.iterator](): Iterator<[unknown, CallbackFunction]> {
    return this.#functions.entries();
  }

  #add(names: readonly (keyof unknown[])[], entry: CallbackFunction): void {
    for (const name of names) this.#functions.set(Array.prototype[name], entry);
  }
}
