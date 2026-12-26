import type { IntTerm, Smt } from '../smt/smt.ts';

/**
 * A sum of columns of one row with whole-number factors, plus a constant: `amount - refunded + 0`.
 * An invariant that says "this is never negative for any row" also says something about the
 * totals of the table. A linear form is what makes that step possible.
 */
export class LinearForm {
  readonly #factors: ReadonlyMap<string, number>;
  readonly #constant: number;

  constructor(factors: ReadonlyMap<string, number>, constant: number) {
    this.#factors = factors;
    this.#constant = constant;
  }

  plus(other: LinearForm): LinearForm {
    const factors = new Map(this.#factors);
    for (const [key, factor] of other.#factors) factors.set(key, (factors.get(key) ?? 0) + factor);
    return new LinearForm(factors, this.#constant + other.#constant);
  }

  times(factor: number): LinearForm {
    return new LinearForm(new Map([...this.#factors].map(([key, each]) => [key, each * factor])), this.#constant * factor);
  }

  minus(other: LinearForm): LinearForm {
    return this.plus(other.times(-1));
  }

  /**
   * The value of the form with each column replaced by a term, and the constant counted `count` times.
   * For one row, `count` is 1. For a whole table, each column is its total and `count` is the number of rows.
   * Gives nothing when the form names a column of another row, or a column without a term.
   */
  over(smt: Smt, row: string, column: (name: string) => IntTerm | undefined, count: IntTerm): IntTerm | undefined {
    let sum = count.mul(smt.intValue(this.#constant));
    for (const [key, factor] of this.#factors) {
      const [owner, name] = key.split('/');
      const term = owner === row && name !== undefined ? column(name) : undefined;
      if (term === undefined) return undefined;
      sum = sum.add(term.mul(smt.intValue(factor)));
    }
    return sum;
  }
}

/** The form that is one column of one row. */
export function columnForm(row: string, column: string): LinearForm {
  return new LinearForm(new Map([[`${row}/${column}`, 1]]), 0);
}

export function constantForm(value: number): LinearForm {
  return new LinearForm(new Map(), value);
}
