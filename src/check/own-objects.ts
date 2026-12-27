import { executions } from './execution.ts';
import type { Execution, Executions } from './execution.ts';
import { rowTurns } from './row-turns.ts';
import type { RowTurn, RowTurns } from './row-turns.ts';

const { concat, filter, flat, flatMap, map, slice, splice, toReversed, toSorted, toSpliced, with: changed } = Array.prototype;

/** The built-in functions whose result is always a new list or a new object. `find` and `pop` are not here, because they give what was in the list already. */
const makers = new Set<unknown>([
  concat, filter, flat, flatMap, map, slice, splice, toReversed, toSorted, toSpliced, changed,
  Array, Array.from, Array.of, Object.entries, Object.fromEntries, Object.keys, Object.values,
]);

/**
 * Knows the lists and the objects that a run made itself.
 * Everything else can be older than the run, such as a list of the module. A real request finds there what the requests before it left, and the check does not follow that.
 * An object that nobody told of counts as older, so a mistake here only refuses too much.
 */
export class OwnObjects {
  readonly #executions: Executions;
  readonly #turns: RowTurns;
  readonly #madeBy = new WeakMap<object, Execution>();
  /** The turn of a loop over rows that made an object. An object that no turn made is not here. */
  readonly #madeIn = new WeakMap<object, RowTurn>();

  constructor(runs: Executions, turns: RowTurns) {
    this.#executions = runs;
    this.#turns = turns;
  }

  /** The current code made this object. */
  add(value: unknown): void {
    const run = this.#executions.served();
    if (!run || typeof value !== 'object' || value === null) return;
    this.#madeBy.set(value, run);
    const turn = this.#turns.current();
    if (turn) this.#madeIn.set(value, turn);
  }

  /** Whether this turn of a loop over rows made the object. */
  isMadeIn(turn: RowTurn, value: unknown): boolean {
    return typeof value === 'object' && value !== null && this.#madeIn.get(value) === turn;
  }

  /** The app called a function and got this result. */
  result(called: unknown, value: unknown): void {
    if (makers.has(called)) this.add(value);
  }

  /** Whether the run that goes on now made this object. */
  has(value: unknown): boolean {
    const run = this.#executions.served();
    return run !== undefined && typeof value === 'object' && value !== null && this.#madeBy.get(value) === run;
  }
}

export const ownObjects = new OwnObjects(executions, rowTurns);
