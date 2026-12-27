import { ownObjects } from '../check/own-objects.ts';
import { moduleState } from './module-state.ts';
import type { Line } from './tree.ts';

/** When something was made or started. The later one of two has the higher number. */
export type Moment = number;

/** Knows when each variable, each list and each object of the app was made, beside the start of each call. */
class Ages {
  #latest: Moment = 0;
  readonly #objects = new WeakMap<object, Moment>();

  /** A moment after every one before it. */
  next(): Moment {
    this.#latest += 1;
    return this.#latest;
  }

  /** The running code made this list or object now. */
  made(value: unknown, line: Line): void {
    ownObjects.add(value);
    if (typeof value !== 'object' || value === null) return;
    this.#objects.set(value, this.next());
    moduleState.made(value, line);
  }

  /** When an object was made. One that nobody told of counts as older than everything, so a mistake here only refuses too much. */
  of(value: object): Moment {
    return this.#objects.get(value) ?? 0;
  }
}

export const ages = new Ages();
