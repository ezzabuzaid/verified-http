import { HTTPException } from 'hono/http-exception';
import { errorClasses } from './contents.ts';

/** A built-in function that only computes. */
export class ComputingFunction {
  /** The object that has the function, such as `Math` or `Set.prototype`. As the receiver of its own function it says nothing about the values of the app. */
  readonly home: object | undefined;
  /** Whether it changes its receiver, as `add` does. */
  readonly changesReceiver: boolean;

  constructor(home: object | undefined, changesReceiver: boolean) {
    this.home = home;
    this.changesReceiver = changesReceiver;
  }
}

/**
 * The built-in functions that run for real in a check run, when they get plain values only.
 * A function is on the list only when all of this is true:
 * - it reads nothing but its receiver and its arguments;
 * - it changes nothing, or only its own receiver;
 * - it gives the same result for the same input on every machine and at every time. So nothing here reads the clock, the time zone, the language of the machine or a random number,
 *   and of `Math` only the functions are here whose result the standard gives exactly.
 * A function that never looks at the values that it gets is a moving function, and one that is useless without a callback is a callback function. Neither is here.
 */
export class ComputingFunctions {
  readonly #called = new Map<unknown, ComputingFunction>();
  readonly #constructed = new Map<unknown, ComputingFunction>();

  constructor() {
    this.#add(globalThis, ['Array', 'BigInt', 'Boolean', 'Number', 'String', 'decodeURI', 'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'isFinite', 'isNaN', 'parseFloat', 'parseInt']);
    this.#add(Math, ['abs', 'ceil', 'clz32', 'floor', 'fround', 'imul', 'max', 'min', 'round', 'sign', 'sqrt', 'trunc']);
    this.#add(Number, ['isFinite', 'isInteger', 'isNaN', 'isSafeInteger']);
    this.#add(BigInt, ['asIntN', 'asUintN']);
    this.#add(JSON, ['parse', 'stringify']);
    this.#add(Object, ['hasOwn', 'is', 'isExtensible', 'isFrozen', 'isSealed']);
    this.#add(Reflect, ['get', 'has', 'ownKeys']);
    this.#add(Array, ['isArray']);
    this.#add(String, ['fromCharCode', 'fromCodePoint', 'raw']);
    this.#add(Date, ['UTC']);

    this.#add(Object.prototype, ['hasOwnProperty', 'propertyIsEnumerable']);
    this.#add(Number.prototype, ['toExponential', 'toFixed', 'toPrecision', 'toString', 'valueOf']);
    this.#add(Boolean.prototype, ['valueOf']);
    this.#add(BigInt.prototype, ['toString', 'valueOf']);
    this.#add(String.prototype, [
      'at', 'charAt', 'charCodeAt', 'codePointAt', 'concat', 'endsWith', 'includes', 'indexOf', 'isWellFormed', 'lastIndexOf', 'padEnd', 'padStart', 'repeat', 'replace', 'replaceAll',
      'slice', 'split', 'startsWith', 'substring', 'toLowerCase', 'toString', 'toUpperCase', 'toWellFormed', 'trim', 'trimEnd', 'trimStart', 'valueOf',
    ]);
    this.#add(Array.prototype, ['includes', 'indexOf', 'join', 'lastIndexOf', 'toString']);
    this.#add(Set.prototype, ['difference', 'entries', 'has', 'intersection', 'isDisjointFrom', 'isSubsetOf', 'isSupersetOf', 'keys', 'symmetricDifference', 'union', 'values']);
    this.#addChanging(Set.prototype, ['add', 'clear', 'delete']);
    this.#add(Map.prototype, ['entries', 'get', 'has', 'keys', 'values']);
    this.#addChanging(Map.prototype, ['clear', 'delete', 'set']);
    this.#add(Date.prototype, ['getTime', 'getUTCDate', 'getUTCDay', 'getUTCFullYear', 'getUTCHours', 'getUTCMilliseconds', 'getUTCMinutes', 'getUTCMonth', 'getUTCSeconds', 'toISOString', 'toJSON', 'valueOf']);
    this.#addChanging(Date.prototype, ['setTime', 'setUTCDate', 'setUTCFullYear', 'setUTCHours', 'setUTCMilliseconds', 'setUTCMinutes', 'setUTCMonth', 'setUTCSeconds']);

    for (const each of [Array, Map, Set, HTTPException, ...errorClasses]) this.#constructed.set(each, new ComputingFunction(undefined, false));
    for (const each of errorClasses) this.#called.set(each, new ComputingFunction(undefined, false));
  }

  /** Each function that is called. */
  [Symbol.iterator](): Iterator<[unknown, ComputingFunction]> {
    return this.#called.entries();
  }

  /** The entry of a class that stands behind `new` or that a class of the app extends. */
  constructed(called: unknown): ComputingFunction | undefined {
    return this.#constructed.get(called);
  }

  #add<Home extends object>(home: Home, names: readonly (keyof Home)[]): void {
    for (const name of names) this.#called.set(home[name], new ComputingFunction(home, false));
  }

  #addChanging<Home extends object>(home: Home, names: readonly (keyof Home)[]): void {
    for (const name of names) this.#called.set(home[name], new ComputingFunction(home, true));
  }
}
