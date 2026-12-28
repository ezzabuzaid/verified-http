import { types } from 'node:util';
import { isPlainDate, outsideOf } from '../check/contents.ts';
import { refuse } from '../check/execution.ts';
import { isFullStack } from './calls.ts';
import { Thrown } from './completion.ts';
import { partsOf } from './looks.ts';
import { moduleState } from './module-state.ts';
import { nodeModuleOf } from './node-parts.ts';
import type { Line } from './tree.ts';

type HostFunction = (...values: unknown[]) => unknown;

/** Runs code of a library. An error that it throws is an error of the app. */
function raising(work: () => unknown): unknown {
  try {
    return work();
  } catch (error) {
    if (isFullStack(error)) throw error;
    throw new Thrown(error);
  }
}

/** A value that no code of the app made. A request may not use it, and the code of a module may only hand it on and do what its class allows. */
export abstract class Foreign {
  /** How the app got it, such as `zod.object(…)`. */
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  /** What a refusal says about the value, without the line. */
  protected abstract readonly reason: string;

  /** The code does something with the value that the interpreter does not follow. */
  refuseUse(line: Line): never {
    return refuse(`${this.reason}${line.describe()}`);
  }

  /** Only the code of a module may do anything with the value. */
  assertInModule(line: Line): void {
    if (!moduleState.isLoading) this.refuseUse(line);
  }

  /** The value stands where the code calls it, and it is no argument and in no variable there. A request may call only what says so. */
  assertCallable(line: Line): void {
    this.assertInModule(line);
  }

  abstract property(key: string, line: Line): Foreign;

  /** The call `value[key](…)`. */
  abstract callMethod(key: string, values: readonly unknown[], line: Line): unknown;

  /** @param receiver the real object in front of the function */
  call(_receiver: unknown, _values: readonly unknown[], line: Line): unknown {
    return this.refuseUse(line);
  }

  construct(_values: readonly unknown[], line: Line): unknown {
    return this.refuseUse(line);
  }

  /** The real value, for a library that gets this one from the app. @param library the function that gets it, as a reason names it */
  abstract realFor(library: string, line: Line): unknown;
}

/**
 * A real value: it comes from a library, or it stands outside the app, as `process` does.
 * Nothing says what it is at the next request.
 */
abstract class RealValue extends Foreign {
  readonly value: unknown;

  constructor(name: string, value: unknown) {
    super(name);
    this.value = value;
  }

  property(key: string, line: Line): RealValue {
    this.assertInModule(line);
    return this.derived(`${this.name}.${key}`, raising(() => (this.value as Record<string, unknown>)[key]));
  }

  callMethod(key: string, values: readonly unknown[], line: Line): unknown {
    return this.property(key, line).call(this.value, values, line);
  }

  protected abstract derived(name: string, value: unknown): RealValue;
}

/** Whether somebody who gets the value can neither call it nor find something in it. */
function isPlain(value: unknown): boolean {
  return typeof value !== 'function' && (typeof value !== 'object' || value === null);
}

/** Something of the machine or of the process that JavaScript gives a file without an import, and that is not in the table of the interpreter. Nobody calls it, and a library could, so no library gets a function or an object of it. */
class Outside extends RealValue {
  protected get reason(): string {
    return `the interpreter does not follow ${this.name}, which stands outside the app`;
  }

  override realFor(library: string, line: Line): unknown {
    return isPlain(this.value) ? this.value : refuse(`the interpreter does not give ${this.name}, which stands outside the app, to ${library}, which could call it${line.describe()}`);
  }

  protected derived(name: string, value: unknown): Outside {
    return new Outside(name, value);
  }
}

/** The value of a global name that is not in the table, for the code of a module. */
export function outsideGlobal(name: string): Outside | undefined {
  return moduleState.isLoading && name in globalThis ? new Outside(name, Reflect.get(globalThis, name)) : undefined;
}

/**
 * What a library exports, and everything that comes out of it, a text or a number too: it can depend on the machine, the clock or the environment.
 * The code of a module calls its functions as Node.js does.
 */
export class Library extends RealValue {
  readonly #specifier: string;

  /** @param specifier what the import names, such as `zod` */
  constructor(specifier: string, name: string, value: unknown) {
    super(name, value);
    this.#specifier = specifier;
  }

  protected get reason(): string {
    return `the interpreter has no model for ${this.name}, which comes from the library "${this.#specifier}"`;
  }

  protected derived(name: string, value: unknown): RealValue {
    return libraryValue(this.#specifier, name, value);
  }

  /** Refuses the value as a function in the chain of a request: nobody follows what the code of a package does there. */
  refuseInChain(line: Line): never {
    const setting = this.#specifier === 'hono/cors' ? 'CORS is a setting of the framework, and ' : '';
    return refuse(`${setting}the interpreter does not follow ${this.name}, a middleware of the package "${this.#specifier}"${line.describe()}`);
  }

  /** Whether the value comes from zod. What the interpreter reads of a schema is true only for those. */
  get isOfZod(): boolean {
    return /^zod(\/|$)/.test(this.#specifier);
  }

  /** A library that gets a function calls it whenever it wants, such as zod for the value of `default()`. Nobody follows that, also when the function comes from a library itself. */
  override realFor(library: string, line: Line): unknown {
    return typeof this.value === 'function' ? refuse(`the interpreter does not give ${this.name}, a function of the library "${this.#specifier}", to ${library}, which could call it${line.describe()}`) : this.value;
  }

  /** The real value for a function of a library. The interpreter believes what a schema of zod says of itself, so nothing of another library goes into one. */
  givenTo(called: Library, line: Line): unknown {
    if (called.isOfZod && !this.isOfZod && !isPlain(this.value)) return refuse(`the interpreter gives zod only values of zod, and ${this.name} comes from the library "${this.#specifier}"${line.describe()}`);
    return this.realFor(called.name, line);
  }

  override call(receiver: unknown, values: readonly unknown[], line: Line): RealValue {
    return this.#run(values, line, (real) => Reflect.apply(this.value as HostFunction, receiver, real));
  }

  override construct(values: readonly unknown[], line: Line): RealValue {
    return this.#run(values, line, (real) => Reflect.construct(this.value as HostFunction, real));
  }

  #run(values: readonly unknown[], line: Line, work: (real: unknown[]) => unknown): RealValue {
    this.assertInModule(line);
    const handOver = new HandOver(this, line);
    const real = values.map((value) => handOver.realOf(value));
    const assertUnchanged = handOver.end();
    let result: unknown;
    try {
      result = raising(() => work(real));
    } finally {
      // The app can catch an error of the library and go on with the object.
      assertUnchanged();
    }
    if (types.isPromise(result)) {
      // The refusal ends the app, and nobody handles a failure of the promise then.
      result.catch(() => {});
      refuse(`${this.name} gives a promise, and the code of a module cannot wait for it${line.describe()}`);
    }
    return this.derived(`${this.name}(…)`, result);
  }
}

/**
 * What a module of Node.js itself exports, and everything that is read from it. Its functions reach the files, the network and other processes, so a check never calls one:
 * the call of the app would happen for real. A library could call it too, so no library gets a function or an object of it.
 */
export class NodeValue extends RealValue {
  readonly #module: string;

  /** @param module what the import names, such as `node:fs` */
  constructor(module: string, name: string, value: unknown) {
    super(name, value);
    this.#module = module;
  }

  protected get reason(): string {
    return `the interpreter has no model for ${this.name}, which comes from the library "${this.#module}"`;
  }

  protected derived(name: string, value: unknown): NodeValue {
    return new NodeValue(this.#module, name, value);
  }

  override call(_receiver: unknown, _values: readonly unknown[], line: Line): never {
    return this.#refuseCall(line);
  }

  override construct(_values: readonly unknown[], line: Line): never {
    return this.#refuseCall(line);
  }

  #refuseCall(line: Line): never {
    this.assertInModule(line);
    return refuse(`the interpreter does not call ${this.name} of the module "${this.#module}" of Node.js, because a check would do for real what it does${line.describe()}`);
  }

  override realFor(library: string, line: Line): unknown {
    return isPlain(this.value) ? this.value : refuse(`the interpreter does not give ${this.name} of the module "${this.#module}" of Node.js to ${library}, which could call it${line.describe()}`);
  }
}

/** What the app gets from a library. A library can pass on a module of Node.js or a function of one, and that stays a value of Node.js. */
export function libraryValue(specifier: string, name: string, value: unknown): Library | NodeValue {
  const module = nodeModuleOf(value);
  return module === undefined ? new Library(specifier, name, value) : new NodeValue(module, name, value);
}

/** Whether a list has a foreign value as an element, or a list in it has. That value can be a list, and then a function that takes lists apart must not leave it whole. */
export function holdsForeign(value: unknown): boolean {
  const seen = new Set<unknown>();
  const waiting: unknown[] = [value];
  while (waiting.length > 0) {
    const part = waiting.pop();
    if (part instanceof Foreign) return true;
    if (!Array.isArray(part) || seen.has(part)) continue;
    seen.add(part);
    for (const each of part) waiting.push(each);
  }
  return false;
}

/** The parts of an object that a library got, in an order that says where each one stands. */
function looksOf(object: object): readonly unknown[] {
  return [Object.isExtensible(object), types.isDate(object) ? Number(object) : undefined, ...Reflect.ownKeys(object), ...partsOf(object)];
}

/**
 * Makes the real arguments of one call of a library.
 * An object of the app can have values of a library in it, each inside a `Foreign`. So the library gets a copy with the real ones, and nobody may change the two apart:
 * the library may not change its copy, and the app may not change its own object any more.
 */
class HandOver {
  readonly #called: Library;
  readonly #line: Line;
  readonly #copies = new Map<object, object>();

  /** @param called the function of the library that gets the values */
  constructor(called: Library, line: Line) {
    this.#called = called;
    this.#line = line;
  }

  realOf(value: unknown): unknown {
    if (value instanceof Library) return value.givenTo(this.#called, this.#line);
    if (value instanceof Foreign) return value.realFor(this.#called.name, this.#line);
    if (typeof value === 'function') return this.#refuse('a function');
    if (typeof value !== 'object' || value === null) return value;
    const known = this.#copies.get(value);
    if (known) return known;
    const item = moduleState.objectOf(value);
    if (!item || Error.isError(value) || !(outsideOf(value) === 'plain' || isPlainDate(value))) return this.#refuse('an object that it cannot look into');
    item.givenTo(this.#called.name);
    return this.#copyOf(value);
  }

  #refuse(what: string): never {
    return refuse(`the interpreter does not give ${what} to ${this.#called.name}${this.#line.describe()}`);
  }

  /** The copy is known before its parts are copied, because an object can hold itself. */
  #copyOf(value: object): object {
    if (types.isDate(value)) return this.#add(value, new Date(value));
    if (types.isMap(value)) {
      const copy = this.#add(value, new Map<unknown, unknown>());
      for (const [key, each] of value) copy.set(this.realOf(key), this.realOf(each));
      return copy;
    }
    if (types.isSet(value)) {
      const copy = this.#add(value, new Set<unknown>());
      for (const each of value) copy.add(this.realOf(each));
      return copy;
    }
    const copy: object = this.#add(value, Array.isArray(value) ? new Array<unknown>(value.length) : {});
    // A name such as `__proto__` is a property like every other one here.
    for (const [name, each] of Object.entries(value)) Reflect.defineProperty(copy, name, { value: this.realOf(each), writable: true, enumerable: true, configurable: true });
    return copy;
  }

  #add<Copy extends object>(value: object, copy: Copy): Copy {
    this.#copies.set(value, copy);
    return copy;
  }

  /** The library runs now. Gives the check that it changed nothing. */
  end(): () => void {
    const before = [...this.#copies.values()].map((copy) => ({ copy, looks: looksOf(copy) }));
    return () => {
      const isSame = before.every(({ copy, looks }) => {
        const after = looksOf(copy);
        return after.length === looks.length && after.every((each, index) => Object.is(each, looks[index]));
      });
      if (!isSame) refuse(`${this.#called.name} changes an object that the app gave it${this.#line.describe()}`);
    };
  }
}
