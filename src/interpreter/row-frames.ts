import { refuse } from '../check/execution.ts';
import { ages } from './ages.ts';
import type { Moment } from './ages.ts';
import type { Line } from './tree.ts';

/**
 * A piece of code that the check runs once for all rows. A real request runs it once for each row, and never for an empty table.
 * So what it changes outside itself would say nothing about a real request.
 */
export abstract class RowFrame {
  readonly #startedAt: Moment = ages.next();

  /** The code of this piece, or of a call inside it, changes something. */
  change(madeAt: Moment, what: string, line: Line): void {
    if (madeAt <= this.#startedAt) this.refuseChange(what, line);
  }

  protected abstract refuseChange(what: string, line: Line): never;
}

/** One turn of a loop over rows. The words are those of `Executions.changeOutsideTurn`, with the line of interpreted code. */
export class TurnFrame extends RowFrame {
  protected refuseChange(what: string, line: Line): never {
    return refuse(`a loop over rows may change only its row and what the body itself made, because the check runs the body once for all rows, but it changes ${what}${line.describe()}. Use sum() or count() for a total`);
  }
}

/** Code that must be one condition for all rows. It only computes: it changes nothing older than itself, it does not fail and it starts no work. */
export class ConditionFrame extends RowFrame {
  readonly #code: string;
  readonly #why: string;

  constructor(code: string, why: string) {
    super();
    this.#code = code;
    this.#why = why;
  }

  protected refuseChange(what: string, line: Line): never {
    return this.refuseTo(`changes ${what}`, line);
  }

  /** @param act what the code does, such as `ends with an error` */
  refuseTo(act: string, line: Line): never {
    return refuse(`${this.#code} must only compute, because ${this.#why}, but it ${act}${line.describe()}`);
  }
}

/** One run of a filter. */
export function filterFrame(): ConditionFrame {
  return new ConditionFrame('a filter', 'the check runs it once for all rows');
}

/** One run of an invariant, or of a condition in it. */
export function invariantFrame(): ConditionFrame {
  return new ConditionFrame('an invariant', 'the check runs it once for all rows');
}

/** The right side of `&&` or `||` in a filter or an invariant. */
export function rightSideFrame(operator: '&&' | '||'): ConditionFrame {
  return new ConditionFrame(`the right side of "${operator}" in a condition for all rows`, 'the check runs it also for the rows where JavaScript does not');
}
