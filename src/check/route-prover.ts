import type { DatabaseSchema } from '../schema/database-schema.ts';
import { Satisfiable, Undecided, Unsatisfiable } from '../smt/smt.ts';
import type { Answer, BoolTerm, IntTerm, Smt } from '../smt/smt.ts';
import { SumLemmas } from '../store/symbolic/sum-lemmas.ts';
import { NamedRowsView, SymbolicView } from '../store/symbolic/symbolic-view.ts';
import type { TableState } from '../store/symbolic/table-state.ts';
import type { AnyRow, TableView } from '../store/table.ts';
import { conditionTerm } from '../symbolic/symbolic-boolean.ts';
import { Unsupported } from './execution.ts';
import type { InputShape } from './input-shape.ts';
import type { Route, SymbolicRun, SymbolicRunner } from './symbolic-runner.ts';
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
  /** A well-formed database, an allowed request and every invariant, said with "for all ids". */
  readonly quantified: readonly BoolTerm[];
  /** The lemmas about totals. They name rows already. */
  readonly lemmas: readonly BoolTerm[];
}

/**
 * Proves one route by induction.
 * For each path through the handler it assumes that every invariant holds before the request,
 * and asks the solver for a state and a request after which one invariant does not hold.
 * When the solver shows that none exists, the route keeps that invariant: for every state and every request.
 */
export class RouteProver {
  readonly #smt: Smt;
  readonly #runner: SymbolicRunner;
  readonly #schema: DatabaseSchema;
  readonly #invariants: Readonly<Record<string, AnyInvariant>>;
  readonly #lemmas: SumLemmas;

  constructor(smt: Smt, runner: SymbolicRunner, schema: DatabaseSchema, invariants: Readonly<Record<string, AnyInvariant>>) {
    this.#smt = smt;
    this.#runner = runner;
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
    for await (const run of this.#runner.paths(route)) {
      paths += 1;
      shape ??= run.request.shape;
      if (run.execution.reasonGivenUp) {
        settle(new Unknown(run.execution.reasonGivenUp));
        break;
      }
      const premises = this.#premises(run);
      const unmet = await this.#unmetObligation(run, premises);
      if (unmet) {
        settle(new Unknown(unmet));
        break;
      }
      for (const name of names.filter((each) => verdicts.get(each) instanceof Proved)) {
        const verdict = await this.#breaks(run, name, premises);
        if (verdict) verdicts.set(name, verdict);
      }
    }
    return new RouteReport(route, verdicts, paths, shape);
  }

  /**
   * How this path breaks one invariant. Gives nothing when the path keeps it.
   * It asks first about the rows that the request names, which is fast and is enough for most proofs.
   * When that does not prove the invariant, it asks about all rows at once.
   */
  async #breaks(run: SymbolicRun, name: string, premises: Premises): Promise<Verdict | undefined> {
    const aboutNamedRows = await this.#askAboutNamedRows(run, name, premises);
    if (aboutNamedRows instanceof Unsatisfiable) return undefined;
    const candidate = aboutNamedRows instanceof Satisfiable ? aboutNamedRows : undefined;
    const after = new SymbolicView(this.#smt, this.#schema, this.#after(run));
    const holdsAfter = conditionTerm(this.#smt, this.#invariant(name)(after.tables()));
    const aboutAllRows = await this.#smt.solve([...premises.quantified, ...premises.lemmas, ...run.execution.path, this.#smt.not(holdsAfter)], candidate ? 5_000 : 20_000);
    if (aboutAllRows instanceof Unsatisfiable) return undefined;
    if (aboutAllRows instanceof Satisfiable) return new Violated(this.#counterexample(run, aboutAllRows));
    if (candidate) return new Violated(this.#counterexample(run, candidate));
    // When the clock ended either question, the verdict can differ on another run, so the clock is the one to name.
    if (aboutNamedRows instanceof Undecided && aboutNamedRows.endedBy === 'clock') return new Unknown(aboutNamedRows.describe());
    return new Unknown(aboutAllRows.describe());
  }

  /**
   * The question with each "every row" said of the named rows only, one case at a time:
   * the row that may break the invariant is the first named row, the second, …, or another row.
   * Gives "unsatisfiable" when no case breaks the invariant, and nothing when an invariant cannot be said that way.
   */
  async #askAboutNamedRows(run: SymbolicRun, name: string, premises: Premises): Promise<Answer | undefined> {
    try {
      for (let index = 0, cases = 1; index < cases; index += 1) {
        const view = new NamedRowsView(this.#smt, this.#schema, index);
        const named = (table: string): readonly IntTerm[] => [...run.database.touched(table), ...run.database.noted(), ...(view.suspects.get(table) ?? [])];
        const holdsAfter = conditionTerm(this.#smt, this.#invariant(name)(view.refuted(this.#after(run), named)));
        const before = view.assumed(run.database.before(), named);
        const hold = Object.keys(this.#invariants).map((each) => conditionTerm(this.#smt, this.#invariant(each)(before)));
        const statements = [...run.requestFacts(), ...run.database.wellFormedAt(named), ...hold, ...premises.lemmas, ...run.execution.path, ...view.sideConditions, this.#smt.not(holdsAfter)];
        // Decimal numbers are slow for the solver: one case can take half a minute.
        const answer = await this.#smt.solve(statements, 60_000);
        if (!(answer instanceof Unsatisfiable)) return answer;
        cases = view.cases;
      }
      return new Unsatisfiable();
    } catch (error) {
      if (error instanceof Unsupported) return undefined;
      throw error;
    }
  }

  #premises(run: SymbolicRun): Premises {
    const before = new SymbolicView(this.#smt, this.#schema, run.database.before());
    const hold = Object.keys(this.#invariants).map((name) => conditionTerm(this.#smt, this.#invariant(name)(before.tables())));
    const rowFacts = [...before.rowFacts, ...run.database.schemaFacts()];
    const lemmas = [...run.database.before()].flatMap(([table, state]) =>
      this.#lemmas.facts(this.#schema.table(table), state, rowFacts.filter((fact) => fact.table === table), run.database.touched(table), run.database.noted()),
    );
    return { quantified: [...run.given(), ...hold], lemmas };
  }

  /** Something that the model needs and that the solver could not show, such as "this sum stays exact". */
  async #unmetObligation(run: SymbolicRun, premises: Premises): Promise<string | undefined> {
    for (const obligation of run.execution.obligations) {
      const answer = await this.#smt.solve([...premises.quantified, ...premises.lemmas, ...obligation.path, this.#smt.not(obligation.holds)]);
      if (answer instanceof Satisfiable) return `the checker cannot show that ${obligation.description}`;
      if (answer instanceof Undecided) return `the checker cannot show that ${obligation.description}: ${answer.describe()}`;
    }
    return undefined;
  }

  /** A request that fails is undone, so its database after is its database before. */
  #after(run: SymbolicRun): ReadonlyMap<string, TableState> {
    return run.committed ? run.database.after() : run.database.before();
  }

  #counterexample(run: SymbolicRun, answer: Satisfiable): Counterexample {
    const inputs = Object.fromEntries([...run.request.terms].map(([field, term]) => [field.name, field.fromSolver(answer.read(term))]));
    const values: unknown[] = Object.values(inputs);
    const rows = [...run.database.before()].flatMap(([table, state]) =>
      run.database.touched(table).map((id) => {
        const read = this.#schema.table(table).names().map((column) => [column, answer.read(state.column(column).at(id))] as const);
        values.push(...read.map(([, text]) => (Number.isNaN(Number(text)) ? text.replace(/^"|"$/g, '') : Number(text))));
        return `${table} ${answer.read(id)} ${answer.read(state.exists.at(id)) === 'true' ? `has ${read.map(([column, text]) => `${column}=${text}`).join(' ')}` : 'does not exist'}`;
      }),
    );
    return new Counterexample(inputs, run.status, rows, values);
  }

  #invariant(name: string): AnyInvariant {
    const invariant = this.#invariants[name];
    if (!invariant) throw new TypeError(`no invariant "${name}"`);
    return invariant;
  }
}
