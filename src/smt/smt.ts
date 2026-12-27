import { init } from 'z3-solver';
import type { Arith, Bool, Context, Expr, FP, FPRM, FPSort, Model, Seq, Sort, Z3LowLevel } from 'z3-solver';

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
}

/** No values can make every statement true. This is the answer that proves an invariant. */
export class Unsatisfiable {}

/** What ended a question that has no answer: the clock, the step limit, or the solver itself, which gives up on some questions before any limit. */
type Ending = 'clock' | 'steps' | 'solver';

const ENDINGS: Readonly<Record<Ending, string>> = {
  clock: 'the time limit ended a question to the solver, so the result can differ on another run or another machine',
  steps: 'the step limit ended a question to the solver',
  solver: 'the solver gave up on a question before any limit',
};

/** The solver stopped without an answer. */
export class Undecided {
  readonly endedBy: Ending;

  constructor(endedBy: Ending) {
    this.endedBy = endedBy;
  }

  describe(): string {
    return ENDINGS[this.endedBy];
  }
}

export type Answer = Satisfiable | Unsatisfiable | Undecided;

/**
 * The steps of the solver that one millisecond of a time limit is worth.
 * On an idle machine we measured 1,240 to 3,300 steps in a millisecond for the questions of the examples, so they run out of steps first.
 * That is not a promise: on a shared core we measured about 430 steps in a millisecond, and there the clock ended a question first.
 * The decimal question of examples/ledger.ts needs 19 to 56 million steps, so 60 seconds must be worth more than that.
 */
const STEPS_PER_MILLISECOND = 1_000;

/** The one place that talks to Z3. Everything else builds and asks through it. */
export class Smt {
  readonly #z3: Context<'main'>;
  readonly #double: FPSort<'main'>;
  readonly #nearest: FPRM<'main'>;
  /**
   * Every model that the solver gave. The package frees a model when JavaScript collects it, and that changes the numbers of later terms.
   * No test sees it when this list is missing: test/repeatable.test.ts compares printed output, which can stay the same when a model is freed at a random moment.
   */
  readonly #models: Model<'main'>[] = [];
  #names = 0;

  constructor(z3: Context<'main'>) {
    this.#z3 = z3;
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
   * A question that is too hard ends after a number of steps, which is the same in every run.
   * The time limit is for safety: a question that it ends can give another result on another run or another machine.
   */
  async solve(statements: readonly BoolTerm[], timeoutMs = 20_000): Promise<Answer> {
    const solver = new this.#z3.Solver();
    try {
      solver.set('timeout', timeoutMs);
      solver.set('rlimit', timeoutMs * STEPS_PER_MILLISECOND);
      solver.add(...statements);
      const result = await solver.check();
      if (result === 'unsat') return new Unsatisfiable();
      if (result === 'unknown') return new Undecided(this.#ending(solver.reasonUnknown()));
      const model = solver.model();
      this.#models.push(model);
      return new Satisfiable(model);
    } finally {
      solver.release();
    }
  }

  /**
   * Reads the solver's own words. The clock always gives "timeout".
   * The words for the step limit depend on the part of the solver that was at work: "canceled", "push canceled" or "max. resource limit exceeded".
   */
  #ending(reason: string): Ending {
    if (reason === 'timeout') return 'clock';
    if (reason.includes('canceled') || reason.includes('resource limit exceeded')) return 'steps';
    return 'solver';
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
  return new Smt(Context('main'));
}
