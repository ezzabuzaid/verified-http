import { refuse } from '../check/execution.ts';
import type { RowSweep } from '../store/symbolic/row-sweep.ts';
import type { AnyRow } from '../store/table.ts';
import { impersonate } from '../symbolic/symbolic.ts';
import { ages } from './ages.ts';
import { calls } from './calls.ts';
import { assertRead, treeOf } from './functions.ts';
import type { AppFunction } from './functions.ts';
import { Pending } from './pending.ts';
import { filterFrame, invariantFrame } from './row-frames.ts';
import type { ConditionFrame } from './row-frames.ts';
import type { FunctionTree, Line, ReadFunction } from './tree.ts';
import { kindOf } from './values.ts';

/** A condition on one row, as the store asks it. */
export type RowCondition = (row: AnyRow) => boolean;

/**
 * The code of a callback that gets a row. JavaScript gives some of these callbacks the place of the row too, and nothing knows that place, so a callback that takes it is refused.
 * @param name the function that gets the callback, as a reason names it
 */
function codeOf(callback: unknown, name: string, line: Line): ReadFunction {
  const tree = assertRead(treeOf(callback) ?? refuse(`the interpreter follows ${name} only with a function of the app, and it gets ${kindOf(callback)}${line.describe()}`));
  if (tree.rest || tree.parameters.length > 1) refuse(`the callback of ${name} takes more than the row, and the interpreter does not know the place of a row${line.describe()}`);
  return tree;
}

/** Runs a function of the app that must be one condition for all rows. */
function compute(condition: AppFunction, value: unknown, tree: FunctionTree, frame: ConditionFrame): unknown {
  return calls.compute(frame, () => condition(value), tree.line);
}

function rowCondition(callback: unknown, name: string, line: Line, frame: () => ConditionFrame): RowCondition {
  const tree = codeOf(callback, name, line);
  return (row) => impersonate<boolean>(compute(callback as AppFunction, row, tree, frame()));
}

/** The callback of `where()` or `some()`. */
export function filterOf(callback: unknown, name: string, line: Line): RowCondition {
  return rowCondition(callback, name, line, filterFrame);
}

/** The callback of `every()` or `some()` in an invariant. */
export function conditionInInvariant(callback: unknown, name: string, line: Line): RowCondition {
  return rowCondition(callback, name, line, invariantFrame);
}

/** What an invariant of the app says about the tables that it gets. */
export function evaluateInvariant(invariant: AppFunction, db: unknown): unknown {
  const tree = treeOf(invariant) ?? refuse('an invariant is no function of the app');
  return compute(invariant, db, tree, invariantFrame());
}

/**
 * What `where()` gives: an iterator over rows whose number nobody knows. As every iterator it can be read once.
 * `filter()` and `map()` give another one over the same rows. JavaScript runs their callbacks when it reads the rows, and so does this.
 */
export class Rows {
  readonly #sweep: RowSweep;
  readonly #filters: readonly RowCondition[];
  readonly #maps: readonly AppFunction[];
  #isRead = false;

  constructor(sweep: RowSweep, line: Line, filters: readonly RowCondition[] = [], maps: readonly AppFunction[] = []) {
    this.#sweep = sweep;
    this.#filters = filters;
    this.#maps = maps;
    ages.made(this, line);
  }

  /** `for (const row of rows)`: the one row that stands for all, once for each path through the body. */
  turns(line: Line): Iterable<AnyRow> {
    return this.#read(line).rows(calls);
  }

  /** What the body gets for a row. The callbacks of `map()` are the first part of the body, so they run in its turn. */
  valueOf(row: AnyRow, line: Line): unknown {
    let value: unknown = row;
    for (const map of this.#maps) {
      value = map(value);
      if (value instanceof Pending) refuse(`the callback of map() gives a promise for each row${line.describe()}`);
    }
    return value;
  }

  /** The call `rows[name](callback)`. */
  call(name: string, callback: unknown, line: Line): unknown {
    switch (name) {
      case 'some':
        return this.#conditions(name, line).some(filterOf(callback, 'some()', line));
      case 'every':
        return this.#conditions(name, line).every(filterOf(callback, 'every()', line));
      case 'filter': {
        this.#assertUnmapped(name, line);
        const filter = filterOf(callback, 'filter()', line);
        this.#take(line);
        return new Rows(this.#sweep, line, [...this.#filters, filter]);
      }
      case 'map':
        codeOf(callback, 'map()', line);
        this.#take(line);
        return new Rows(this.#sweep, line, this.#filters, [...this.#maps, callback as AppFunction]);
      default:
        return refuse(`the interpreter does not follow "${name}" of the rows of where(), because it does not know how many there are and in which order${line.describe()}`);
    }
  }

  #conditions(name: string, line: Line): RowSweep {
    this.#assertUnmapped(name, line);
    return this.#read(line);
  }

  #assertUnmapped(name: string, line: Line): void {
    if (this.#maps.length > 0) refuse(`the interpreter does not follow "${name}" behind map() on the rows of where()${line.describe()}`);
  }

  #read(line: Line): RowSweep {
    this.#take(line);
    for (const filter of this.#filters) this.#sweep.narrow(filter);
    return this.#sweep;
  }

  /** Whoever reads an iterator changes it for everybody after. How far `some()` read it is not known, so nobody reads it again. */
  #take(line: Line): void {
    if (this.#isRead) refuse(`the rows of where() are read a second time, and a real request finds none left then: call where() again${line.describe()}`);
    calls.change(ages.of(this), 'the rows of where() by reading them', line, undefined);
    this.#isRead = true;
  }
}
