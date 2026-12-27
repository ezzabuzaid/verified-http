import { refuse } from '../../check/execution.ts';
import type { AnyRow } from '../table.ts';
import type { RowSweep } from './row-sweep.ts';

/** The app must not see the sweep, so it stands beside the rows and not in them. */
const sweeps = new WeakMap<SweptRows, RowSweep>();

/**
 * What `where()` gives in a check: an iterator of JavaScript, as a real store gives one.
 * To `instanceof`, `in`, `typeof` and a read of a property it looks like the iterator of a list. It has no name that a real one lacks.
 * Its rows are read through its sweep, and never one by one.
 */
export class SweptRows extends Iterator<AnyRow, undefined> {
  constructor(sweep: RowSweep) {
    super();
    sweeps.set(this, sweep);
  }

  /** Every function of `Iterator`, a spread and a pattern come here. */
  next(): never {
    return refuse('read the rows of where() with a for…of loop');
  }

  override get [Symbol.toStringTag](): string {
    return 'Array Iterator';
  }
}

// The `constructor` of an iterator of a list is `Iterator`, which it has from there.
Reflect.deleteProperty(SweptRows.prototype, 'constructor');

/** The sweep over these rows. A loop of JavaScript would call a `next` that the app put there, and the sweep would not. */
export function sweepOf(rows: SweptRows): RowSweep {
  if (Reflect.ownKeys(rows).length > 0) refuse('the app changed the rows of where(), and a loop over them can then give anything');
  return sweeps.get(rows) ?? refuse('an object stands for the rows of where(), and it is not what where() gave');
}
