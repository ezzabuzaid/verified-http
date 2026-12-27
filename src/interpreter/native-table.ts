import { errorClasses } from '../check/contents.ts';
import { eachOutside, entries, errorsAndMessage, lightReceiver, list, message, newList, noForeign, nothing, places, plainCall, plainDateCall, plainValues, source, together } from './looks.ts';
import type { Look } from './looks.ts';

/** A function of JavaScript or of Node.js, as an app can call it. */
type HostFunction = (...values: never[]) => unknown;

/** What a function changes that was there before the call. */
export type Changed = 'its receiver' | 'its first argument';

/**
 * What a list function reads in one result of its callback: whether it counts as true, whether it is below or above 0, or whether it is a list.
 * `nothing` stands for a function that puts the result into its own result, or drops it.
 */
export type Reading = 'a condition' | 'an order' | 'a list' | 'nothing';

interface Named {
  /** The full name, such as `Array.prototype.map` or `new Set`. A reason names the function by it. */
  readonly name: string;
  readonly called: HostFunction;
}

/** JavaScript itself runs the function, when `look` finds no obstacle. */
export interface RunFunction extends Named {
  /** `computes` reads what it gets, and `moves` puts what it gets into its result or its receiver and never looks at it. */
  readonly kind: 'computes' | 'moves';
  readonly look: Look;
  readonly changes: Changed | undefined;
  /** Whether a list, a set, a map, a date or an error that it gives is always a new one. `at` and `pop` give what was in the list already. */
  readonly makes: boolean;
}

/** JavaScript itself runs the function of a list, with a callback that the interpreter controls. */
export interface CallbackFunction extends Named {
  readonly kind: 'calls back';
  readonly reads: Reading;
  readonly changes: Changed | undefined;
  readonly makes: boolean;
}

/** The interpreter has a meaning of its own for the function, and JavaScript never runs it. */
export interface ModelledFunction extends Named {
  readonly kind: 'modelled';
  readonly model: 'the time' | 'a date' | 'a random number' | 'a random id' | 'the log';
}

export type NativeFunction = RunFunction | CallbackFunction | ModelledFunction;

/** A row of the table without the function itself. */
type RunRule = Omit<RunFunction, keyof Named>;
type Rule = RunRule | Omit<CallbackFunction, keyof Named> | Omit<ModelledFunction, keyof Named>;

const computing: RunRule = { kind: 'computes', look: plainValues, changes: undefined, makes: true };
const computingMethod: RunRule = { kind: 'computes', look: plainCall, changes: undefined, makes: true };
const changingMethod: RunRule = { kind: 'computes', look: plainCall, changes: 'its receiver', makes: false };

function moving(look: Look, makes: boolean, changes?: Changed): RunRule {
  return { kind: 'moves', look, changes, makes };
}

function callingBack(reads: Reading, makes: boolean, changes?: Changed): Rule {
  return { kind: 'calls back', reads, changes, makes };
}

function isHostFunction(value: unknown): value is HostFunction {
  return typeof value === 'function';
}

/** An object such as `Math` or a class such as `Date`, whose own functions an app can call. */
interface Holder {
  readonly name: string;
  readonly functions: ReadonlyMap<string, HostFunction>;
}

/**
 * The functions of JavaScript that an app may call, and what each may get. A call of any other function is refused.
 * A function that JavaScript itself runs is here only when all of this is true:
 * - it reads nothing but its receiver and its arguments, and it changes only what `changes` names;
 * - it gives the same result for the same input on every machine and at every time. So nothing here reads the clock, the time zone or the language of the machine,
 *   and of `Math` only the functions are here whose result the standard gives exactly;
 * - it calls no function that it gets, except a list function with a callback.
 */
class NativeTable {
  readonly #globals = new Map<string, unknown>([['NaN', NaN], ['Infinity', Infinity]]);
  readonly #holders = new Map<unknown, Holder>();
  readonly #called = new Map<unknown, NativeFunction>();
  readonly #constructed = new Map<unknown, NativeFunction>();
  readonly #methods = new Map<unknown, Map<string, NativeFunction>>();

  constructor() {
    this.#addGlobals(computing, ['BigInt', 'Boolean', 'Number', 'String', 'decodeURI', 'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'isFinite', 'isNaN', 'parseFloat', 'parseInt']);
    this.#addGlobals({ ...computing, look: newList }, ['Array']);
    this.#addOwn('Math', Math, [[computing, ['abs', 'ceil', 'clz32', 'floor', 'fround', 'imul', 'max', 'min', 'round', 'sign', 'sqrt', 'trunc']], [{ kind: 'modelled', model: 'a random number' }, ['random']]]);
    this.#addOwn('Number', Number, [[computing, ['isFinite', 'isInteger', 'isNaN', 'isSafeInteger', 'parseFloat', 'parseInt']]]);
    this.#addOwn('BigInt', BigInt, [[computing, ['asIntN', 'asUintN']]]);
    this.#addOwn('JSON', JSON, [[computing, ['parse', 'stringify']]]);
    this.#addOwn('Object', Object, [
      [computing, ['hasOwn', 'is', 'isExtensible', 'isFrozen', 'isSealed']],
      [moving(eachOutside, true), ['entries', 'getOwnPropertyNames', 'keys', 'values']],
      [moving(entries, true), ['fromEntries']],
      [moving(eachOutside, false, 'its first argument'), ['assign']],
    ]);
    this.#addOwn('Reflect', Reflect, [[computing, ['has', 'ownKeys']]]);
    this.#addOwn('Array', Array, [[computing, ['isArray']], [moving(nothing, true), ['of']], [moving(source, true), ['from']]]);
    this.#addOwn('String', String, [[computing, ['fromCharCode', 'fromCodePoint', 'raw']]]);
    this.#addOwn('Date', Date, [[computing, ['UTC']], [{ kind: 'modelled', model: 'the time' }, ['now']]]);
    this.#addOwn('crypto', crypto, [[{ kind: 'modelled', model: 'a random id' }, ['randomUUID']]]);
    this.#addOwn('console', console, [[{ kind: 'modelled', model: 'the log' }, ['debug', 'error', 'info', 'log', 'warn']]]);

    this.#addMethods('Object', Object.prototype, computingMethod, ['hasOwnProperty', 'propertyIsEnumerable']);
    this.#addMethods('Number', Number.prototype, computingMethod, ['toExponential', 'toFixed', 'toPrecision', 'toString', 'valueOf']);
    this.#addMethods('Boolean', Boolean.prototype, computingMethod, ['valueOf']);
    this.#addMethods('BigInt', BigInt.prototype, computingMethod, ['toString', 'valueOf']);
    this.#addMethods('String', String.prototype, computingMethod, [
      'at', 'charAt', 'charCodeAt', 'codePointAt', 'concat', 'endsWith', 'includes', 'indexOf', 'isWellFormed', 'lastIndexOf', 'padEnd', 'padStart', 'repeat', 'replace', 'replaceAll',
      'slice', 'split', 'startsWith', 'substring', 'toLowerCase', 'toString', 'toUpperCase', 'toWellFormed', 'trim', 'trimEnd', 'trimStart', 'valueOf',
    ]);
    this.#addMethods('Set', Set.prototype, computingMethod, ['difference', 'entries', 'has', 'intersection', 'isDisjointFrom', 'isSubsetOf', 'isSupersetOf', 'symmetricDifference', 'union', 'values', 'keys']);
    this.#addMethods('Set', Set.prototype, changingMethod, ['add', 'clear', 'delete']);
    this.#addMethods('Map', Map.prototype, computingMethod, ['entries', 'has', 'keys', 'values']);
    this.#addMethods('Map', Map.prototype, { ...computingMethod, makes: false }, ['get']);
    this.#addMethods('Map', Map.prototype, changingMethod, ['clear', 'delete', 'set']);
    this.#addMethods('Date', Date.prototype, { ...computingMethod, look: plainDateCall }, ['getTime', 'getUTCDate', 'getUTCDay', 'getUTCFullYear', 'getUTCHours', 'getUTCMilliseconds', 'getUTCMinutes', 'getUTCMonth', 'getUTCSeconds', 'toISOString', 'toJSON', 'valueOf']);
    this.#addMethods('Date', Date.prototype, { ...changingMethod, look: plainDateCall }, ['setTime', 'setUTCDate', 'setUTCFullYear', 'setUTCHours', 'setUTCMilliseconds', 'setUTCMinutes', 'setUTCMonth', 'setUTCSeconds']);

    const lists = (rule: Rule, names: readonly (string & keyof unknown[])[]): void => this.#addMethods('Array', Array.prototype, rule, names);
    lists(computingMethod, ['includes', 'indexOf', 'join', 'lastIndexOf', 'toString']);
    lists(moving(list, true), ['entries', 'keys', 'toReversed', 'values']);
    lists(moving(together(list, places(0, 2)), false), ['at']);
    lists(moving(together(list, places(0, 2)), true), ['slice', 'toSpliced']);
    lists(moving(together(list, places(0, 1)), true), ['with']);
    lists(moving(together(list, noForeign), true), ['concat']);
    lists(moving(together(list, noForeign, places(0, 1), lightReceiver), true), ['flat']);
    lists(moving(list, false, 'its receiver'), ['pop', 'push', 'reverse', 'shift', 'unshift']);
    lists(moving(together(list, places(0, 2)), true, 'its receiver'), ['splice']);
    lists(moving(together(list, places(0, 3)), false, 'its receiver'), ['copyWithin']);
    lists(moving(together(list, places(1, 3)), false, 'its receiver'), ['fill']);
    lists(callingBack('nothing', true), ['map']);
    lists(callingBack('nothing', false), ['forEach', 'reduce', 'reduceRight']);
    lists(callingBack('a condition', true), ['filter']);
    lists(callingBack('a condition', false), ['every', 'find', 'findIndex', 'findLast', 'findLastIndex', 'some']);
    lists(callingBack('a list', true), ['flatMap']);
    lists(callingBack('an order', true), ['toSorted']);
    lists(callingBack('an order', false, 'its receiver'), ['sort']);

    this.#addClass(Array, { ...computing, look: newList });
    this.#addClass(Map, computing);
    this.#addClass(Set, computing);
    this.#addClass(Date, { kind: 'modelled', model: 'a date' });
    for (const each of errorClasses) {
      const rule: Rule = { ...computing, look: each === AggregateError ? errorsAndMessage : message };
      this.#addGlobals(rule, [each.name]);
      this.#addClass(each, rule);
    }
  }

  /** The value of a global name. Gives nothing for a name that is not in the table. */
  global(name: string): { readonly value: unknown } | undefined {
    return this.#globals.has(name) ? { value: this.#globals.get(name) } : undefined;
  }

  /** The object or the class that has functions of its own, such as `Math`. */
  holder(value: unknown): Holder | undefined {
    return this.#holders.get(value);
  }

  /** The function that an app has as a value, such as `Math.max`. A method is no value for an app, so it is not found here. */
  called(value: unknown): NativeFunction | undefined {
    return this.#called.get(value);
  }

  /** The class behind `new`. */
  constructed(value: unknown): NativeFunction | undefined {
    return this.#constructed.get(value);
  }

  /** The method that the instances of a class have. @param prototype where JavaScript finds it */
  method(prototype: object, name: string): NativeFunction | undefined {
    return this.#methods.get(prototype)?.get(name);
  }

  /** Each function that is called, and each class that stands behind `new`. */
  get functions(): { readonly called: readonly NativeFunction[]; readonly constructed: readonly NativeFunction[] } {
    return { called: [...this.#called.values(), ...[...this.#methods.values()].flatMap((each) => [...each.values()])], constructed: [...this.#constructed.values()] };
  }

  #addGlobals(rule: Rule, names: readonly string[]): void {
    for (const name of names) {
      const called: unknown = Reflect.get(globalThis, name);
      this.#globals.set(name, called);
      this.#called.set(called, this.#named(name, called, rule));
    }
  }

  #addOwn<Home extends object>(name: string, home: Home, rows: readonly (readonly [Rule, readonly (string & keyof Home)[]])[]): void {
    const functions = new Map<string, HostFunction>();
    for (const [rule, keys] of rows) {
      for (const key of keys) {
        const entry = this.#named(`${name}.${key}`, home[key], rule);
        functions.set(key, entry.called);
        // `Number.parseInt` is `parseInt` itself.
        if (!this.#called.has(entry.called)) this.#called.set(entry.called, entry);
      }
    }
    this.#globals.set(name, home);
    this.#holders.set(home, { name, functions });
  }

  #addMethods<Home extends object>(name: string, prototype: Home, rule: Rule, keys: readonly (string & keyof Home)[]): void {
    const methods = this.#methods.get(prototype) ?? new Map<string, NativeFunction>();
    this.#methods.set(prototype, methods);
    for (const key of keys) methods.set(key, this.#named(`${name}.prototype.${key}`, prototype[key], rule));
  }

  #addClass(made: abstract new (...values: never) => object, rule: Rule): void {
    this.#globals.set(made.name, made);
    this.#constructed.set(made, this.#named(`new ${made.name}`, made, rule));
  }

  #named(name: string, called: unknown, rule: Rule): NativeFunction {
    if (!isHostFunction(called)) throw new TypeError(`${name} is no function`);
    return { ...rule, name, called };
  }
}

export const nativeTable = new NativeTable();
