import { refuse } from '../check/execution.ts';
import { HostObject } from './host-object.ts';
import type { Line } from './tree.ts';

/**
 * What `c.var` gives: the values that `c.set()` put into the map of the request. The app can read a name of it and hand it on, and nothing else.
 * Hono makes a new object at each read of `c.var`, so a later `c.set()` does not change one that the app kept.
 */
export class RequestValues extends HostObject {
  readonly #values: ReadonlyMap<string, unknown>;

  constructor(values: ReadonlyMap<string, unknown>) {
    super('c.var');
    this.#values = new Map(values);
  }

  override read(key: string, line: Line): unknown {
    if (this.#values.has(key)) return this.#values.get(key);
    // The real object gets a function of JavaScript from its class there.
    return key in Object.prototype ? this.refuseName(key, line) : undefined;
  }

  /** The code computes with the object itself, or asks for something else than one name. */
  refuseUse(line: Line): never {
    return refuse(`the interpreter follows c.var only where the code reads a name of it, such as c.var.user${line.describe()}`);
  }

  /** Whether JavaScript takes the object for a promise. */
  get isThenable(): boolean {
    return typeof this.#values.get('then') === 'function';
  }
}
