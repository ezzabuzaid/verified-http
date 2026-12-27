import type { DatabaseSchema } from '../schema/database-schema.ts';
import { Satisfiable, Undecided, Unsatisfiable } from '../smt/smt.ts';
import type { Answer, BoolTerm, IntTerm, Smt } from '../smt/smt.ts';
import { SumLemmas } from '../store/symbolic/sum-lemmas.ts';
import type { RowFact } from '../store/symbolic/sum-lemmas.ts';
import { NamedRowsView, SymbolicView } from '../store/symbolic/symbolic-view.ts';
import type { AnyRow, TableView } from '../store/table.ts';
import { conditionTerm } from '../symbolic/symbolic-boolean.ts';
import { GaveUp, Unexplained } from './ending.ts';
import type { MeantEnding } from './ending.ts';
import { executions } from './execution.ts';
import type { FrontEnd, Route } from './front-end.ts';
import type { InputShape } from './input-shape.ts';
import { Refusal } from './refusal.ts';
import type { SymbolicRun } from './symbolic-run.ts';
import { Counterexample, Proved, Unknown, Violated } from './verdict.ts';
import type { Verdict } from './verdict.ts';

/** An invariant of any app, as the checker calls it. */
export type AnyInvariant = (db: Readonly<Record<string, TableView<AnyRow>>>) => boolean;

/** The verdict of one route for each invariant. */
export class RouteReport {
  readonly route: Route;
  readonly verdicts: ReadonlyMap<string, Verdict>;
  readonly paths: number;
  readonly shape: InputShape | undefined;

  constructor(route: Route, verdicts: ReadonlyMap<string, Verdict>, paths: number, shape: InputShape | undefined) {
    this.route = route;
    this.verdicts = verdicts;
    this.paths = paths;
    this.shape = shape;
  }
}

/** What a proof may assume about one run. */
interface Premises {
  /** A well-formed database, an allowed request and every invariant that the checker can read, said with "for all ids". */
  readonly quantified: readonly BoolTerm[];
  /** The lemmas about totals. They name rows already. */
  readonly lemmas: readonly BoolTerm[];
  /** The names of the invariants in `quantified`. */
  readonly readable: readonly string[];
  /** Why the checker cannot read each of the other invariants. A proof without them assumes less, so it still holds. */
  readonly unreadable: ReadonlyMap<string, string>;
}

/**
 * Proves one route by induction.
 * For each path through the handler it assumes that every invariant holds before the request,
 * and asks the solver for a state and a request after which one invariant does not hold.
 * When the solver shows that none exists, the route keeps that invariant: for every state and every request.
 */
export class RouteProver {
  readonly #smt: Smt;
  readonly #frontEnd: FrontEnd;
  readonly #schema: DatabaseSchema;
  readonly #invariants: Readonly<Record<string, AnyInvariant>>;
  readonly #lemmas: SumLemmas;

  constructor(smt: Smt, frontEnd: FrontEnd, schema: DatabaseSchema, invariants: Readonly<Record<string, AnyInvariant>>) {
    this.#smt = smt;
    this.#frontEnd = frontEnd;
    this.#schema = schema;
    this.#invariants = invariants;
    this.#lemmas = new SumLemmas(smt);
  }

  async prove(route: Route): Promise<RouteReport> {
    const names = Object.keys(this.#invariants);
    const verdicts = new Map<string, Verdict>(names.map((name) => [name, new Proved()]));
    const settle = (verdict: Verdict): void => {
      for (const name of names) verdicts.set(name, verdict);
    };
    let paths = 0;
    let shape: InputShape | undefined;
    let unexplained: Unexplained | undefined;
    for await (const run of this.#frontEnd.paths(route)) {
      paths += 1;
      shape ??= run.request.shape;
      const { ending } = run;
      if (ending instanceof GaveUp) {
        settle(new Unknown(ending.reason));
        break;
      }
      if (ending instanceof Unexplained) {
        if (!unexplained && (await this.#isPossible(run))) unexplained = ending;
        continue;
      }
      const premises = this.#premises(run);
      const unmet = await this.#unmetObligation(run, premises);
      if (unmet) {
        settle(new Unknown(unmet));
        break;
      }
      for (const name of names.filter((each) => verdicts.get(each) instanceof Proved)) {
        const verdict = await this.#breaks(run, ending, name, premises);
        if (verdict) verdicts.set(name, verdict);
      }
    }
    // One path without a meant ending is enough to hold back a proof. A bug that another path shows is still a bug.
    if (unexplained) {
      for (const [name, verdict] of verdicts) if (verdict instanceof Proved) verdicts.set(name, new Unknown(unexplained.reason));
    }
    return new RouteReport(route, verdicts, paths, shape);
  }

  /** Whether some request can take this path. A handler asks about the same value more than once, so many paths contradict themselves. Without an answer the path counts as possible. */
  async #isPossible(run: SymbolicRun): Promise<boolean> {
    return !((await this.#smt.solve([...run.given(), ...run.execution.path], 20_000_000)) instanceof Unsatisfiable);
  }

  /**
   * How this path breaks one invariant. Gives nothing when the path keeps it.
   * It asks first about the rows that the request names, which is fast and is enough for most proofs.
   * When that does not prove the invariant, it asks about all rows at once.
   */
  async #breaks(run: SymbolicRun, ending: MeantEnding, name: string, premises: Premises): Promise<Verdict | undefined> {
    const unreadable = premises.unreadable.get(name);
    if (unreadable !== undefined) return new Unknown(unreadable);
    const aboutNamedRows = await this.#askAboutNamedRows(run, ending, name, premises);
    if (aboutNamedRows instanceof Unsatisfiable) return undefined;
    const candidate = aboutNamedRows instanceof Satisfiable ? aboutNamedRows : undefined;
    const after = new SymbolicView(this.#smt, this.#schema, run.after(ending));
    const holdsAfter = this.#read(name, after.tables());
    if (holdsAfter instanceof Refusal) return new Unknown(holdsAfter.message);
    const aboutAllRows = await this.#smt.solve([...premises.quantified, ...premises.lemmas, ...run.execution.path, this.#smt.not(holdsAfter)], candidate ? 5_000_000 : 20_000_000);
    if (aboutAllRows instanceof Unsatisfiable) return undefined;
    const violated = (found: Satisfiable): Violated => new Violated(this.#counterexample(run, ending, found), [...premises.unreadable.keys()]);
    if (aboutAllRows instanceof Satisfiable) return violated(aboutAllRows);
    if (candidate) return violated(candidate);
    return new Unknown(aboutAllRows.describe());
  }

  /**
   * The question with each "every row" said of the named rows only, one case at a time:
   * the row that may break the invariant is the first named row, the second, …, or another row.
   * Gives "unsatisfiable" when no case breaks the invariant, and nothing when an invariant cannot be said that way.
   */
  async #askAboutNamedRows(run: SymbolicRun, ending: MeantEnding, name: string, premises: Premises): Promise<Answer | undefined> {
    try {
      for (let index = 0, cases = 1; index < cases; index += 1) {
        const view = new NamedRowsView(this.#smt, this.#schema, index);
        const named = (table: string): readonly IntTerm[] => [...run.database.touched(table), ...run.database.noted(), ...(view.suspects.get(table) ?? [])];
        const holdsAfter = this.#holds(name, view.refuted(run.after(ending), named));
        const before = view.assumed(run.database.before(), named);
        const hold = premises.readable.map((each) => this.#holds(each, before));
        const statements = [...run.requestFacts(), ...run.database.wellFormedAt(named), ...hold, ...premises.lemmas, ...run.execution.path, ...view.sideConditions, this.#smt.not(holdsAfter)];
        // Decimal numbers are slow for the solver: the case of examples/ledger.ts takes 19 to 56 million steps, which can be half a minute.
        const answer = await this.#smt.solve(statements, 60_000_000);
        if (!(answer instanceof Unsatisfiable)) return answer;
        cases = view.cases;
      }
      return new Unsatisfiable();
    } catch (error) {
      if (error instanceof Refusal) return undefined;
      throw error;
    }
  }

  #premises(run: SymbolicRun): Premises {
    const hold = new Map<string, BoolTerm>();
    const unreadable = new Map<string, string>();
    const rowFacts: RowFact[] = [];
    for (const name of Object.keys(this.#invariants)) {
      // Each invariant has a view of its own, so an invariant that the checker cannot read leaves no fact about a row behind.
      const before = new SymbolicView(this.#smt, this.#schema, run.database.before());
      const holds = this.#read(name, before.tables());
      if (holds instanceof Refusal) {
        unreadable.set(name, holds.message);
      } else {
        hold.set(name, holds);
        rowFacts.push(...before.rowFacts);
      }
    }
    rowFacts.push(...run.database.schemaFacts());
    const lemmas = [...run.database.before()].flatMap(([table, state]) =>
      this.#lemmas.facts(this.#schema.table(table), state, rowFacts.filter((fact) => fact.table === table), run.database.touched(table), run.database.noted()),
    );
    return { quantified: [...run.given(), ...hold.values()], lemmas, readable: [...hold.keys()], unreadable };
  }

  /** Something that the model needs and that the solver could not show, such as "this sum stays exact". */
  async #unmetObligation(run: SymbolicRun, premises: Premises): Promise<string | undefined> {
    for (const obligation of run.execution.obligations) {
      const answer = await this.#smt.solve([...premises.quantified, ...premises.lemmas, ...obligation.path, this.#smt.not(obligation.holds)], 20_000_000);
      if (answer instanceof Satisfiable) return `the checker cannot show that ${obligation.description}`;
      if (answer instanceof Undecided) return `the checker cannot show that ${obligation.description}: ${answer.describe()}`;
    }
    return undefined;
  }

  #counterexample(run: SymbolicRun, ending: MeantEnding, answer: Satisfiable): Counterexample {
    const inputs = Object.fromEntries([...run.request.terms].map(([field, term]) => [field.name, field.fromSolver(answer.readText(term) ?? answer.read(term))]));
    const values: unknown[] = Object.values(inputs);
    const rows = [...run.database.before()].flatMap(([table, state]) =>
      run.database.touched(table).map((id) => {
        const cells = this.#schema.table(table).names().map((column) => [column, state.column(column).at(id)] as const);
        values.push(...cells.map(([, cell]) => answer.readText(cell) ?? Number(answer.read(cell))));
        const row = `${table} ${answer.read(id)}`;
        if (answer.read(state.exists.at(id)) !== 'true') return `${row} does not exist`;
        return `${row} has ${cells.map(([column, cell]) => `${column}=${answer.read(cell)}`).join(' ')}`;
      }),
    );
    return new Counterexample(inputs, ending.status, rows, values);
  }

  /** The statement that an invariant holds in one state. It throws a `Refusal` when the checker cannot read the invariant. */
  #holds(name: string, tables: Parameters<AnyInvariant>[0]): BoolTerm {
    const invariant = this.#invariants[name];
    if (!invariant) throw new TypeError(`no invariant "${name}"`);
    return executions.evaluate(() => conditionTerm(this.#smt, invariant(tables)));
  }

  /** The same statement, or the refusal, which makes only this invariant UNKNOWN. */
  #read(name: string, tables: Parameters<AnyInvariant>[0]): BoolTerm | Refusal {
    try {
      return this.#holds(name, tables);
    } catch (error) {
      if (error instanceof Refusal) return error;
      throw error;
    }
  }
}
