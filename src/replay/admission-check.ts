import { isLost } from '../check/ending.ts';
import type { FrontEnd } from '../check/front-end.ts';
import type { SymbolicRun } from '../check/symbolic-run.ts';
import type { DatabaseSchema } from '../schema/database-schema.ts';
import { Satisfiable, Undecided } from '../smt/smt.ts';
import type { BoolTerm, Smt } from '../smt/smt.ts';
import { readImage } from '../store/image.ts';
import type { TableImage } from '../store/image.ts';
import type { TableState } from '../store/symbolic/table-state.ts';
import type { Transition } from './state-explorer.ts';

/** Real steps, sorted by what the model says about them. */
export interface Admissions {
  readonly allowed: number;
  /** The steps that the model does not allow. */
  readonly refused: readonly string[];
  /** The steps for which the solver stopped without an answer. */
  readonly undecided: number;
}

/**
 * Checks the symbolic model against steps that really happened.
 * A proof covers a real step only when the model allows that step:
 * from the same database and the same request, some path of the model gives the same answer and the same database.
 */
export class AdmissionCheck {
  readonly #smt: Smt;
  readonly #frontEnd: FrontEnd;
  readonly #schema: DatabaseSchema;

  constructor(smt: Smt, frontEnd: FrontEnd, schema: DatabaseSchema) {
    this.#smt = smt;
    this.#frontEnd = frontEnd;
    this.#schema = schema;
  }

  async check(transitions: readonly Transition[]): Promise<Admissions> {
    const refused: string[] = [];
    let allowed = 0;
    let undecided = 0;
    for (const transition of transitions) {
      const admission = await this.#admission(transition);
      if (admission === 'allowed') allowed += 1;
      else if (admission === 'undecided') undecided += 1;
      else refused.push(`${transition.action.label} on ${transition.before}`);
    }
    return { allowed, refused, undecided };
  }

  /** One path that allows the step is enough. Without one, the step is refused only when the solver answered for every path. */
  async #admission(transition: Transition): Promise<'allowed' | 'refused' | 'undecided'> {
    let admission: 'refused' | 'undecided' = 'refused';
    for await (const run of this.#frontEnd.paths(transition.action.route)) {
      const { ending } = run;
      if (isLost(ending)) return 'allowed';
      if (ending.status !== transition.status) continue;
      const after = run.after(ending);
      const statements = [
        ...run.given(),
        ...run.execution.path,
        ...this.#holds(run.database.before(), transition.before),
        ...this.#holds(after, transition.after),
        ...this.#request(run, transition),
        this.#smt.equal(run.execution.clock, this.#smt.intValue(transition.clock)),
      ];
      const answer = await this.#smt.solve(statements, 20_000_000);
      if (answer instanceof Satisfiable) return 'allowed';
      if (answer instanceof Undecided) admission = 'undecided';
    }
    return admission;
  }

  #request(run: SymbolicRun, transition: Transition): BoolTerm[] {
    return [...run.request.terms].map(([field, term]) => field.is(this.#smt, term, transition.action.body[field.name]));
  }

  /** The statement "the symbolic database holds exactly this content". */
  #holds(states: ReadonlyMap<string, TableState>, snapshot: string): BoolTerm[] {
    const image = readImage(snapshot);
    return [...states].flatMap(([table, state]) => this.#tableHolds(table, state, image[table] ?? { nextId: 1, rows: [] }));
  }

  #tableHolds(table: string, state: TableState, image: TableImage): BoolTerm[] {
    const smt = this.#smt;
    const schema = this.#schema.table(table);
    const names = schema.names();
    const rows = image.rows.map(([id, stored]) => ({ id: smt.intValue(id), values: new Map(names.map((name, index) => [name, schema.kind(name).restore(stored[index] ?? 0)])) }));
    const any = smt.int(smt.fresh('any id'));
    const statements = [smt.forAll(any, smt.equal(state.exists.at(any), smt.or(...rows.map((row) => smt.equal(any, row.id))))), smt.equal(state.count, smt.intValue(rows.length))];
    for (const row of rows) {
      for (const name of names) statements.push(smt.equal(state.column(name).at(row.id), schema.kind(name).lift(smt, row.values.get(name))));
    }
    const sum = (name: string, among: typeof rows): number => among.reduce((total, row) => total + Number(row.values.get(name)), 0);
    for (const name of schema.summable()) {
      const total = state.total(name);
      if (total) statements.push(smt.equal(total, smt.intValue(sum(name, rows))));
    }
    for (const by of schema.groupKeys()) {
      const keys = [...new Set(rows.map((row) => Number(row.values.get(by))))];
      const outside = smt.int(smt.fresh('any group'));
      const isOutside = smt.not(smt.or(...keys.map((key) => smt.equal(outside, smt.intValue(key)))));
      const counts = state.groupCount(by);
      for (const key of keys) {
        const members = rows.filter((row) => Number(row.values.get(by)) === key);
        if (counts) statements.push(smt.equal(counts.at(smt.intValue(key)), smt.intValue(members.length)));
        for (const name of schema.summable()) {
          const totals = state.groupTotal(by, name);
          if (totals) statements.push(smt.equal(totals.at(smt.intValue(key)), smt.intValue(sum(name, members))));
        }
      }
      if (counts) statements.push(smt.forAll(outside, smt.implies(isOutside, smt.equal(counts.at(outside), smt.intValue(0)))));
      for (const name of schema.summable()) {
        const totals = state.groupTotal(by, name);
        if (totals) statements.push(smt.forAll(outside, smt.implies(isOutside, smt.equal(totals.at(outside), smt.intValue(0)))));
      }
    }
    return statements;
  }
}
