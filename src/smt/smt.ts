import { init } from 'z3-solver';
import type { Arith, Bool, Context, Expr, FP, FPRM, FPSort, Model, Seq, Solver, Sort, Z3LowLevel } from 'z3-solver';

/** A formula that the solver reasons about. It stands for a value that is not known yet. */
export type Term = Expr<'main'>;
export type BoolTerm = Bool<'main'>;
export type IntTerm = Arith<'main'>;
export type FloatTerm = FP<'main'>;
export type StringTerm = Seq<'main'>;

/** One write to a map: the value that one id now has. */
interface Write<Value extends Term> {
  readonly id: IntTerm;
  readonly value: Value;
}

/**
 * One column of a table of any size: a map from a row id to a value.
 * It is a function that gives the value of each id before any write, and the list of the writes since then.
 * A read looks at the writes from the last to the first, then at the function.
 * (The solver has a built-in array type for this. It is very slow when the values are decimal numbers.)
 */
export class IdMap<Value extends Term> {
  readonly #initial: (id: IntTerm) => Value;
  readonly #choose: (condition: BoolTerm, then: Value, otherwise: Value) => Value;
  readonly #writes: readonly Write<Value>[];

  constructor(initial: (id: IntTerm) => Value, choose: (condition: BoolTerm, then: Value, otherwise: Value) => Value, writes: readonly Write<Value>[] = []) {
    this.#initial = initial;
    this.#choose = choose;
    this.#writes = writes;
  }

  at(id: IntTerm): Value {
    return this.#writes.reduce((value, write) => this.#choose(id.eq(write.id), write.value, value), this.#initial(id));
  }

  with(id: IntTerm, value: Value): IdMap<Value> {
    return new IdMap(this.#initial, this.#choose, [...this.#writes, { id, value }]);
  }
}

/** The solver found values that make every statement true. */
export class Satisfiable {
  readonly #model: Model<'main'>;

  constructor(model: Model<'main'>) {
    this.#model = model;
  }

  /** The value that the solver chose for a term, as text. */
  read(term: Term): string {
    const value = this.#model.eval(term, true);
    if ('value' in value && typeof value.value === 'function') return String(value.value());
    return String(value);
  }

  /** The text that the solver chose for a text term. A term of another sort has none. */
  readText(term: Term): string | undefined {
    const value = this.#model.eval(term, true);
    return this.#model.ctx.isString(value) ? value.asString() : undefined;
  }
}

/** No values can make every statement true. This is the answer that proves an invariant. */
export class Unsatisfiable {}

/** The solver stopped without an answer. The steps that it took say why, and the load of the machine does not change them. */
export class Undecided {
  readonly used: number;
  readonly limit: number;

  constructor(used: number, limit: number) {
    this.used = used;
    this.limit = limit;
  }

  describe(): string {
    return this.used >= this.limit ? 'the step limit ended a question to the solver' : 'the solver gave up on a question before any limit';
  }
}

export type Answer = Satisfiable | Unsatisfiable | Undecided;

/**
 * The clock ended a question before the solver took its steps. This is no answer, because it depends on the speed of the machine.
 * So it is an error, and no code can take it for an `Answer`.
 */
export class ClockEnded extends Error {
  constructor(used: number, limit: number, milliseconds: number) {
    super(`a question to the solver had no answer after ${milliseconds} ms, with ${used} of its ${limit} steps taken`);
  }
}

/**
 * The clock of a question allows a solver that takes only this many steps in a millisecond.
 * We measured 490 to 3,300 on an idle machine and about 430 on a shared core. So only a hang or a far slower machine lets the clock end a question.
 */
const SLOWEST_STEPS_PER_MILLISECOND = 100;

/** Code used the solver while a question ran. This is a mistake in the caller, never an answer. */
export class SolverBusy extends Error {
  constructor(call: string) {
    super(`"${call}" was called while the solver works on a question: both would change the same memory`);
  }
}

/**
 * What the package itself calls while a question runs: the question, the read of its error code, and the release of an object that JavaScript collected.
 * The solver allows a release from another thread, because the package turns that on for each context.
 */
const SAFE_DURING_A_QUESTION = /^solver_check_assumptions$|^get_error_code$|dec_ref$/;

/**
 * Lets the solver do one thing at a time. A question runs in the solver's own thread, and everything else runs in the thread of JavaScript, on the same memory.
 * Every term, also one that a method of another term makes, comes from a function of the package's low-level `Z3` object. So the guard is on those functions, all of them.
 */
export class SolverTurns {
  #asking = false;

  constructor(z3: Z3LowLevel['Z3']) {
    for (const [name, call] of Object.entries<unknown>({ ...z3 })) {
      if (typeof call !== 'function' || SAFE_DURING_A_QUESTION.test(name)) continue;
      const guarded = (...parts: unknown[]): unknown => {
        if (this.#asking) throw new SolverBusy(name);
        return Reflect.apply(call, z3, parts);
      };
      Object.assign(z3, { [name]: guarded });
    }
  }

  /** Runs one question. Until it ends, every other call of the solver throws `SolverBusy`. */
  async ask<Result>(question: () => Promise<Result>): Promise<Result> {
    this.#asking = true;
    try {
      return await question();
    } finally {
      this.#asking = false;
    }
  }
}

/** The one place that talks to Z3. Everything else builds and asks through it. */
export class Smt {
  readonly #z3: Context<'main'>;
  readonly #turns: SolverTurns;
  readonly #double: FPSort<'main'>;
  readonly #nearest: FPRM<'main'>;
  /**
   * Every model that the solver gave. The package frees a model when JavaScript collects it, and that changes the numbers of later terms.
   * No test sees it when this list is missing: test/repeatable.test.ts compares printed output, which can stay the same when a model is freed at a random moment.
   */
  readonly #models: Model<'main'>[] = [];
  #names = 0;

  constructor(z3: Context<'main'>, turns: SolverTurns) {
    this.#z3 = z3;
    this.#turns = turns;
    this.#double = z3.Float.sort64();
    this.#nearest = z3.FloatRM.RNE();
  }

  /** A name that no other term has. */
  fresh(base: string): string {
    this.#names += 1;
    return `${base}#${this.#names}`;
  }

  int(name: string): IntTerm {
    return this.#z3.Int.const(name);
  }

  intValue(value: number): IntTerm {
    return this.#z3.Int.val(value);
  }

  float(name: string): FloatTerm {
    return this.#z3.Float.const(name, this.#double);
  }

  floatValue(value: number): FloatTerm {
    return this.#z3.Float.val(value, this.#double);
  }

  string(name: string): StringTerm {
    return this.#z3.String.const(name);
  }

  stringValue(value: string): StringTerm {
    return this.#z3.String.val(value);
  }

  bool(name: string): BoolTerm {
    return this.#z3.Bool.const(name);
  }

  truth(value: boolean): BoolTerm {
    return this.#z3.Bool.val(value);
  }

  intMap(name: string): IdMap<IntTerm> {
    return this.#map(name, this.#z3.Int.sort(), (term) => this.asInt(term));
  }

  boolMap(name: string): IdMap<BoolTerm> {
    return this.#map(name, this.#z3.Bool.sort(), (term) => this.asBool(term));
  }

  floatMap(name: string): IdMap<Term> {
    return this.#map(name, this.#double, (term) => term);
  }

  stringMap(name: string): IdMap<Term> {
    return this.#map(name, this.#z3.String.sort(), (term) => term);
  }

  /** An integer map seen as a map of plain terms, for code that handles every kind of column. */
  plainIntMap(name: string): IdMap<Term> {
    return this.#map(name, this.#z3.Int.sort(), (term) => term);
  }

  #map<Value extends Term>(name: string, values: Sort<'main'>, narrow: (term: Term) => Value): IdMap<Value> {
    const initial = this.#z3.Function.declare(name, this.#z3.Int.sort(), values);
    return new IdMap(
      (id) => narrow(initial.call(id)),
      (condition, then, otherwise) => narrow(this.#z3.If(condition, then, otherwise)),
    );
  }

  not(term: BoolTerm): BoolTerm {
    return this.#z3.Not(term);
  }

  and(...terms: BoolTerm[]): BoolTerm {
    return terms.length === 0 ? this.truth(true) : this.#z3.And(...terms);
  }

  or(...terms: BoolTerm[]): BoolTerm {
    return terms.length === 0 ? this.truth(false) : this.#z3.Or(...terms);
  }

  implies(condition: BoolTerm, consequence: BoolTerm): BoolTerm {
    return this.#z3.Implies(condition, consequence);
  }

  ite(condition: BoolTerm, then: Term, otherwise: Term): Term {
    return this.#z3.If(condition, then, otherwise);
  }

  equal(left: Term, right: Term): BoolTerm {
    return left.eq(right);
  }

  forAll(bound: IntTerm, body: BoolTerm): BoolTerm {
    return this.#z3.ForAll([bound], body);
  }

  exists(bound: IntTerm, body: BoolTerm): BoolTerm {
    return this.#z3.Exists([bound], body);
  }

  floatAdd(left: FloatTerm, right: FloatTerm): FloatTerm {
    return left.add(this.#nearest, right);
  }

  floatSubtract(left: FloatTerm, right: FloatTerm): FloatTerm {
    return left.sub(this.#nearest, right);
  }

  floatMultiply(left: FloatTerm, right: FloatTerm): FloatTerm {
    return left.mul(this.#nearest, right);
  }

  floatDivide(left: FloatTerm, right: FloatTerm): FloatTerm {
    return left.div(this.#nearest, right);
  }

  /** Equality as JavaScript's === compares two numbers: NaN is equal to nothing, and 0 equals -0. */
  floatEqual(left: FloatTerm, right: FloatTerm): BoolTerm {
    return this.and(left.le(right), left.ge(right));
  }

  floatIsFinite(term: FloatTerm): BoolTerm {
    return this.and(this.not(term.isNaN()), this.not(term.isInf()));
  }

  asInt(term: Term): IntTerm {
    if (this.#z3.isArith(term)) return term;
    throw new TypeError(`expected a whole-number term, got ${String(term)}`);
  }

  asBool(term: Term): BoolTerm {
    if (this.#z3.isBool(term)) return term;
    throw new TypeError(`expected a true-or-false term, got ${String(term)}`);
  }

  asFloat(term: Term): FloatTerm {
    if (this.#z3.isFP(term)) return term;
    throw new TypeError(`expected a decimal-number term, got ${String(term)}`);
  }

  asString(term: Term): StringTerm {
    if (this.#z3.isString(term)) return term;
    throw new TypeError(`expected a text term, got ${String(term)}`);
  }

  /**
   * Asks whether any values make every statement true at once.
   * A question that is too hard ends after `steps` steps, which is the same in every run.
   * The clock is only a guard against a hang. When it ends the question, this throws `ClockEnded`.
   * Until the answer is there, a new term and another question throw `SolverBusy`.
   */
  async solve(statements: readonly BoolTerm[], steps: number): Promise<Answer> {
    const solver = new this.#z3.Solver();
    try {
      const milliseconds = Math.ceil(steps / SLOWEST_STEPS_PER_MILLISECOND);
      solver.set('timeout', milliseconds);
      solver.set('rlimit', steps);
      solver.add(...statements);
      const before = this.#stepsSoFar(solver);
      const result = await this.#turns.ask(() => solver.check());
      if (result === 'unsat') return new Unsatisfiable();
      if (result === 'unknown') {
        // The solver counts in 32 bits and starts again at 0 after 4,294,967,295. The shift takes the difference in 32 bits too, so it stays right.
        const used = (this.#stepsSoFar(solver) - before) >>> 0;
        // The count comes first: a question that took all its steps ends the same way everywhere, whatever the clock did.
        if (used < steps && solver.reasonUnknown() === 'timeout') throw new ClockEnded(used, steps, milliseconds);
        return new Undecided(used, steps);
      }
      const model = solver.model();
      this.#models.push(model);
      return new Satisfiable(model);
    } finally {
      solver.release();
    }
  }

  /** The steps that the solver took for every question until now. It keeps one count for all of them. */
  #stepsSoFar(solver: Solver<'main'>): number {
    const statistics = solver.statistics();
    try {
      return statistics.get('rlimit count');
    } finally {
      statistics.release();
    }
  }
}

/**
 * Stops the garbage collector of JavaScript from freeing terms inside the solver.
 * The solver gives the number of a freed term to a new term, and those numbers decide which values it finds first.
 * So a collection at another moment gave another counterexample. Terms now live as long as the process.
 * The package has no option for this, and holding every term is not enough.
 */
function keepTerms(z3: Z3LowLevel['Z3']): void {
  z3.dec_ref = () => undefined;
}

export async function startSmt(): Promise<Smt> {
  const { Context, Z3 } = await init();
  keepTerms(Z3);
  return new Smt(Context('main'), new SolverTurns(Z3));
}
