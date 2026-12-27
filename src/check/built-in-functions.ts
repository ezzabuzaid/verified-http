import { CallbackFunctions } from './callback-functions.ts';
import type { CallbackFunction } from './callback-functions.ts';
import { ComputingFunctions } from './computing-functions.ts';
import type { ComputingFunction } from './computing-functions.ts';
import { MovingFunctions } from './moving-functions.ts';
import type { MovingFunction } from './moving-functions.ts';

export type BuiltInFunction = ComputingFunction | MovingFunction | CallbackFunction;

/** The built-in functions that JavaScript itself runs in a check run. Each is of one class only, because the class says what it may get. */
export class BuiltInFunctions {
  readonly #functions = new Map<unknown, BuiltInFunction>();
  readonly #computing = new ComputingFunctions();

  constructor() {
    const lists: readonly Iterable<[unknown, BuiltInFunction]>[] = [this.#computing, new MovingFunctions(), new CallbackFunctions()];
    for (const each of lists) {
      for (const [called, entry] of each) {
        if (this.#functions.has(called)) throw new TypeError(`${String(called)} is on two lists of built-in functions`);
        this.#functions.set(called, entry);
      }
    }
  }

  /** The entry of a function that is called. */
  called(called: unknown): BuiltInFunction | undefined {
    return this.#functions.get(called);
  }

  /** The entry of a class that stands behind `new` or that a class of the app extends. */
  constructed(called: unknown): ComputingFunction | undefined {
    return this.#computing.constructed(called);
  }
}
