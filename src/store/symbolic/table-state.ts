import type { TableSchema } from '../../schema/database-schema.ts';
import type { BoolTerm, IdMap, IntTerm, Smt, Term } from '../../smt/smt.ts';

interface Parts {
  readonly exists: IdMap<BoolTerm>;
  readonly columns: ReadonlyMap<string, IdMap<Term>>;
  readonly totals: ReadonlyMap<string, IntTerm>;
  readonly count: IntTerm;
  /** The total of a column over each group, under the key `link column/column`. */
  readonly groupTotals: ReadonlyMap<string, IdMap<IntTerm>>;
  /** The number of rows of each group, under the link column. */
  readonly groupCounts: ReadonlyMap<string, IdMap<IntTerm>>;
}

/**
 * One table of any size at one moment.
 * Each column is a map from id to value. Beside the rows, the state keeps the running totals,
 * because a solver cannot add up a table whose size it does not know.
 * A state never changes: each write gives a new state.
 */
export class TableState {
  readonly #smt: Smt;
  readonly #schema: TableSchema;
  readonly #parts: Parts;

  constructor(smt: Smt, schema: TableSchema, parts: Parts) {
    this.#smt = smt;
    this.#schema = schema;
    this.#parts = parts;
  }

  get exists(): IdMap<BoolTerm> {
    return this.#parts.exists;
  }

  get count(): IntTerm {
    return this.#parts.count;
  }

  column(name: string): IdMap<Term> {
    const column = this.#parts.columns.get(name);
    if (!column) throw new TypeError(`the table has no column "${name}"`);
    return column;
  }

  total(column: string): IntTerm | undefined {
    return this.#parts.totals.get(column);
  }

  groupTotal(by: string, column: string): IdMap<IntTerm> | undefined {
    return this.#parts.groupTotals.get(`${by}/${column}`);
  }

  groupCount(by: string): IdMap<IntTerm> | undefined {
    return this.#parts.groupCounts.get(by);
  }

  withRow(id: IntTerm, values: ReadonlyMap<string, Term>): TableState {
    const columns = new Map([...this.#parts.columns].map(([name, column]) => [name, column.with(id, this.#given(values, name))]));
    return this.#with({ exists: this.exists.with(id, this.#smt.truth(true)), columns }).#shifted(1, (name) => this.#given(values, name));
  }

  withoutRow(id: IntTerm): TableState {
    return this.#shifted(-1, (name) => this.column(name).at(id)).#with({ exists: this.exists.with(id, this.#smt.truth(false)) });
  }

  withChanges(id: IntTerm, changes: ReadonlyMap<string, Term>): TableState {
    const columns = new Map([...this.#parts.columns].map(([name, column]) => [name, changes.has(name) ? column.with(id, this.#given(changes, name)) : column]));
    return this.#shifted(-1, (name) => this.column(name).at(id))
      .#with({ columns })
      .#shifted(1, (name) => changes.get(name) ?? this.column(name).at(id));
  }

  /**
   * The state after a loop wrote some columns of many rows at once.
   * `next` gives, for the row `row`, the new value of each written column.
   * The new totals are not known. Only their direction is: when no row went down, the total did not go down.
   */
  rewritten(row: IntTerm, next: ReadonlyMap<string, Term>, assume: (fact: BoolTerm) => void): TableState {
    const smt = this.#smt;
    const columns = new Map(this.#parts.columns);
    const totals = new Map(this.#parts.totals);
    const groupTotals = new Map(this.#parts.groupTotals);
    const groupCounts = new Map(this.#parts.groupCounts);
    for (const [name, value] of next) {
      const column = this.#schema.kind(name).map(smt, smt.fresh(`${name} after a loop`));
      assume(smt.forAll(row, smt.equal(column.at(row), value)));
      columns.set(name, column);
    }
    for (const by of this.#schema.groupKeys().filter((key) => next.has(key))) {
      groupCounts.set(by, smt.intMap(smt.fresh(`count by ${by} after a loop`)));
      for (const name of this.#schema.summable()) groupTotals.set(`${by}/${name}`, smt.intMap(smt.fresh(`total of ${name} by ${by} after a loop`)));
    }
    for (const name of this.#schema.summable().filter((summed) => next.has(summed))) {
      const change = smt.asInt(this.#given(next, name)).sub(smt.asInt(this.column(name).at(row)));
      const noneWentDown = smt.forAll(row, smt.implies(this.exists.at(row), change.ge(smt.intValue(0))));
      const noneWentUp = smt.forAll(row, smt.implies(this.exists.at(row), change.le(smt.intValue(0))));
      const before = this.total(name);
      const after = smt.int(smt.fresh(`total of ${name} after a loop`));
      if (before) {
        assume(smt.implies(noneWentDown, after.ge(before)));
        assume(smt.implies(noneWentUp, after.le(before)));
      }
      totals.set(name, after);
      for (const by of this.#schema.groupKeys().filter((key) => !next.has(key))) {
        const groupBefore = this.groupTotal(by, name);
        const groupAfter = smt.intMap(smt.fresh(`total of ${name} by ${by} after a loop`));
        const key = smt.int(smt.fresh('group'));
        if (groupBefore) {
          assume(smt.implies(noneWentDown, smt.forAll(key, groupAfter.at(key).ge(groupBefore.at(key)))));
          assume(smt.implies(noneWentUp, smt.forAll(key, groupAfter.at(key).le(groupBefore.at(key)))));
        }
        groupTotals.set(`${by}/${name}`, groupAfter);
      }
    }
    return this.#with({ columns, totals, groupTotals, groupCounts });
  }

  /** Adds one row to the totals, or takes one row out of them. */
  #shifted(direction: 1 | -1, value: (column: string) => Term): TableState {
    const smt = this.#smt;
    const moved = (total: IntTerm, by: IntTerm): IntTerm => (direction === 1 ? total.add(by) : total.sub(by));
    const one = smt.intValue(1);
    const totals = new Map([...this.#parts.totals].map(([name, total]) => [name, moved(total, smt.asInt(value(name)))]));
    const groupTotals = new Map(this.#parts.groupTotals);
    const groupCounts = new Map(this.#parts.groupCounts);
    for (const by of this.#schema.groupKeys()) {
      const key = smt.asInt(value(by));
      const counts = this.groupCount(by);
      if (counts) groupCounts.set(by, counts.with(key, moved(counts.at(key), one)));
      for (const name of this.#schema.summable()) {
        const group = this.groupTotal(by, name);
        if (group) groupTotals.set(`${by}/${name}`, group.with(key, moved(group.at(key), smt.asInt(value(name)))));
      }
    }
    return this.#with({ totals, count: moved(this.count, one), groupTotals, groupCounts });
  }

  #with(changed: Partial<Parts>): TableState {
    return new TableState(this.#smt, this.#schema, { ...this.#parts, ...changed });
  }

  #given(values: ReadonlyMap<string, Term>, column: string): Term {
    const value = values.get(column);
    if (!value) throw new TypeError(`no value for the column "${column}"`);
    return value;
  }
}
