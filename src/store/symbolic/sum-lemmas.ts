import type { TableSchema } from '../../schema/database-schema.ts';
import type { BoolTerm, IntTerm, Smt } from '../../smt/smt.ts';
import type { LinearForm } from '../../symbolic/linear-form.ts';
import type { TableState } from './table-state.ts';

/** A form that is never negative for any row of a table, and the name of the row in the keys of the form. */
export interface RowFact {
  readonly table: string;
  readonly row: string;
  readonly form: LinearForm;
}

/**
 * Facts that tie the totals of a table to its rows.
 * The solver sees a total as one number with no link to the rows. These facts give the link:
 * when `amount - refunded` is never negative for any row, then the same form over the totals
 * is at least as large as that form over any rows we name.
 */
export class SumLemmas {
  readonly #smt: Smt;

  constructor(smt: Smt) {
    this.#smt = smt;
  }

  /**
   * @param touched the rows that the handler read or wrote
   * @param keys the group values that the handler or an invariant can ask about
   */
  facts(schema: TableSchema, state: TableState, rowFacts: readonly RowFact[], touched: readonly IntTerm[], keys: readonly IntTerm[]): BoolTerm[] {
    const smt = this.#smt;
    const zero = smt.intValue(0);
    const one = smt.intValue(1);
    const facts: BoolTerm[] = [];
    /** The form over the touched rows of one group, each row counted once. */
    const overTouched = (fact: RowFact, inGroup: (id: IntTerm) => BoolTerm): IntTerm =>
      touched.reduce((sum, id, index) => {
        const value = fact.form.over(smt, fact.row, (column) => smt.asInt(state.column(column).at(id)), one);
        if (!value) return sum;
        const countedOnce = smt.and(state.exists.at(id), inGroup(id), ...touched.slice(0, index).map((earlier) => smt.not(smt.equal(earlier, id))));
        return sum.add(smt.asInt(smt.ite(countedOnce, value, zero)));
      }, zero);

    for (const fact of rowFacts) {
      const overTable = fact.form.over(smt, fact.row, (column) => state.total(column), state.count);
      if (overTable) facts.push(overTable.sub(overTouched(fact, () => smt.truth(true))).ge(zero));
      for (const by of schema.groupKeys()) {
        for (const key of keys) {
          const count = state.groupCount(by);
          const overGroup = count ? fact.form.over(smt, fact.row, (column) => state.groupTotal(by, column)?.at(key), count.at(key)) : undefined;
          if (overGroup) facts.push(overGroup.sub(overTouched(fact, (id) => smt.equal(state.column(by).at(id), key))).ge(zero));
        }
      }
    }
    for (const by of schema.groupKeys()) {
      for (const key of keys) facts.push(this.#emptyGroup(schema, state, by, key));
    }
    return facts;
  }

  /** A group without rows has a count of 0 and totals of 0. */
  #emptyGroup(schema: TableSchema, state: TableState, by: string, key: IntTerm): BoolTerm {
    const smt = this.#smt;
    const zero = smt.intValue(0);
    const row = smt.int(smt.fresh('row'));
    const noRow = smt.forAll(row, smt.implies(state.exists.at(row), smt.not(smt.equal(state.column(by).at(row), key))));
    const count = state.groupCount(by);
    const empty = [count ? count.at(key).eq(zero) : smt.truth(true), ...schema.summable().map((column) => state.groupTotal(by, column)?.at(key).eq(zero) ?? smt.truth(true))];
    return smt.implies(noRow, smt.and(...empty));
  }
}
