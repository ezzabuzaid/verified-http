import { RowSweep } from '../store/symbolic/row-sweep.ts';
import type { LoopFacts } from '../store/symbolic/row-sweep.ts';
import { assertUsable, asSymbolic } from '../symbolic/symbolic.ts';
import type { Side, Symbolic } from '../symbolic/symbolic.ts';
import { SymbolicBoolean } from '../symbolic/symbolic-boolean.ts';
import { SymbolicDate } from '../symbolic/symbolic-date.ts';
import { SymbolicInteger } from '../symbolic/symbolic-integer.ts';
import { appErrors } from './app-errors.ts';
import { executions, OpenRun, refuse } from './execution.ts';
import type { Executions } from './execution.ts';
import { honoApps } from './hono-apps.ts';
import { replayBudget, replayClock } from './manual-clock.ts';
import type { ManualClock, StepBudget } from './manual-clock.ts';
import { requestGuard } from './request-guard.ts';

type Binary = (left: any, right: any) => unknown;

/** What each operator does on plain JavaScript values. */
const PLAIN: Readonly<Record<string, Binary>> = {
  '+': (left, right) => left + right,
  '-': (left, right) => left - right,
  '*': (left, right) => left * right,
  '/': (left, right) => left / right,
  '%': (left, right) => left % right,
  '<': (left, right) => left < right,
  '<=': (left, right) => left <= right,
  '>': (left, right) => left > right,
  '>=': (left, right) => left >= right,
  '===': (left, right) => left === right,
  '!==': (left, right) => left !== right,
  '==': (left, right) => left == right,
  '!=': (left, right) => left != right,
};

/** The operators that give a new whole number. JavaScript rounds it when it is too large. */
const ROUNDING = new Set(['+', '-', '*']);

/** A name from outside the app, such as `fetch` or a function of `node:fs`. Any use of it ends the run. */
class Outside {
  readonly #name: string;
  readonly #known: WeakSet<object>;

  constructor(name: string, known: WeakSet<object>) {
    this.#name = name;
    this.#known = known;
  }

  /** A stand-in for the outside value. It can be passed around, but not called, read or compared. */
  standIn(): unknown {
    const reach = (): never => refuse(`the handler uses ${this.#name}, which is outside the store`);
    const standIn: object = new Proxy(function outside() {}, {
      apply: reach,
      construct: reach,
      get: (_target, property) => (property === Symbol.toPrimitive ? reach : new Outside(`${this.#name}.${String(property)}`, this.#known).standIn()),
    });
    this.#known.add(standIn);
    return standIn;
  }
}

/** The place that a compound assignment such as `o.a += 1` reads once and writes once. */
class Reference {
  readonly old: unknown;
  readonly write: (value: unknown) => void;

  constructor(old: unknown, write: (value: unknown) => void) {
    this.old = old;
    this.write = write;
  }
}

/**
 * JavaScript cannot give `>` or `if` a meaning for a symbolic value.
 * So the checker rewrites an app before it loads it: `a > b` becomes `$.op('>', a, b)`,
 * and `if (c)` becomes `if ($.branch(c))`. This class is that `$`.
 * On plain values each method does what the operator did.
 */
export class Operators {
  readonly #executions: Executions;
  readonly #clock: ManualClock;
  readonly #budget: StepBudget;
  readonly #outside = new WeakSet<object>();
  /** The left side that `goesOn` stopped at. `kept` is the very next call, so one place is enough. */
  #kept: unknown;

  constructor(runs: Executions, clock: ManualClock, budget: StepBudget) {
    this.#executions = runs;
    this.#clock = clock;
    this.#budget = budget;
  }

  op(operator: string, left: unknown, right: unknown): unknown {
    this.#usable(left);
    this.#usable(right);
    const symbolicLeft = asSymbolic(left);
    if (symbolicLeft) return this.#binary(symbolicLeft, operator, right, 'left');
    const symbolicRight = asSymbolic(right);
    if (symbolicRight) return this.#binary(symbolicRight, operator, left, 'right');
    const plain = PLAIN[operator];
    return plain ? plain(left, right) : refuse(`the operator "${operator}"`);
  }

  not(value: unknown): unknown {
    this.#usable(value);
    if (value instanceof SymbolicBoolean) return value.not();
    return asSymbolic(value) ? refuse('"!" on a value that is not a condition') : !value;
  }

  /** `-value`. It is not `0 - value`: that gives 0 for 0, where `-value` gives -0, and it cannot take a BigInt. */
  negate(value: any): unknown {
    this.#usable(value);
    const symbolic = asSymbolic(value);
    return symbolic ? this.#binary(symbolic, '-', -0, 'right') : -value;
  }

  /** `left && right`, where the right side can act. */
  and(left: unknown, right: () => unknown): unknown {
    if (left instanceof SymbolicBoolean && this.#isOneCondition(left)) return left.and(right());
    return this.goesOn('&&', left) ? right() : this.kept();
  }

  /** `left || right`, where the right side can act. */
  or(left: unknown, right: () => unknown): unknown {
    if (left instanceof SymbolicBoolean && this.#isOneCondition(left)) return left.or(right());
    return this.goesOn('||', left) ? right() : this.kept();
  }

  /** `left && right`, where the right side only compares. Both sides stay one condition, so a handler takes no decision here. */
  quietAnd(left: unknown, right: () => unknown): unknown {
    if (left instanceof SymbolicBoolean) {
      const other = this.#tried(right);
      if (other !== undefined) return left.and(other);
    }
    return this.and(left, right);
  }

  /** `left || right`, where the right side only compares. */
  quietOr(left: unknown, right: () => unknown): unknown {
    if (left instanceof SymbolicBoolean) {
      const other = this.#tried(right);
      if (other !== undefined) return left.or(other);
    }
    return this.or(left, right);
  }

  /** Whether `left && …` or `left || …` runs its right side. A handler takes a decision here, so the right side runs on one path only. */
  goesOn(operator: '&&' | '||', left: unknown): boolean {
    this.#usable(left);
    if (asSymbolic(left) && !(left instanceof SymbolicBoolean)) refuse(`"${operator}" on a value that is not a condition`);
    // On its path a decided condition is plain true or false, so nothing asks it again.
    const value = left instanceof SymbolicBoolean ? this.#decide(left) : left;
    const goesOn = operator === '&&' ? Boolean(value) : !value;
    if (!goesOn) this.#kept = value;
    return goesOn;
  }

  /** The result of `&&` or `||` when its right side does not run. */
  kept(): unknown {
    const value = this.#kept;
    this.#kept = undefined;
    return value;
  }

  /** The place `object[key]`. A compound assignment reads it before its right side runs. */
  ref(object: any, key: any): Reference {
    return new Reference(object[key], (value) => {
      object[key] = value;
    });
  }

  /** A place that only the code of a class can reach: `o.#a` or `super[k]`. */
  refBy<Part>(part: Part, read: (part: Part) => unknown, write: (part: Part, value: unknown) => void): Reference {
    return new Reference(read(part), (value) => write(part, value));
  }

  /** `o.a += 1` is `write(ref(o, 'a'), '+', 1)`. */
  write(reference: Reference, operator: string, right: unknown): unknown {
    const value = this.op(operator, reference.old, right);
    reference.write(value);
    return value;
  }

  /** Stands in front of each write that can outlive its function: `seen = true` is `($.writes('changes the variable "seen"'), seen = true)`. */
  writes(write: string): void {
    this.#executions.write(write);
  }

  /** The condition of an `if`, a `? :` or a loop. */
  branch(condition: unknown): boolean {
    this.#usable(condition);
    if (condition instanceof SymbolicBoolean) return this.#decide(condition);
    return asSymbolic(condition) ? refuse('a condition on a value that is not true or false') : Boolean(condition);
  }

  /** The thing that a `for…of` loop reads. */
  iterate(iterable: unknown, facts: LoopFacts): unknown {
    return iterable instanceof RowSweep ? iterable.rows(facts) : iterable;
  }

  /** One step of a `while`, `for` or `do` loop. */
  tick(): void {
    const execution = this.#executions.current();
    if (execution) execution.tick();
    else this.#budget.spend();
  }

  /**
   * The entry of a function of the app. Only a check run counts it: the functions of a file also run while it loads, and an invariant is a function too.
   * @param received the values of the parameters of the function
   */
  enter(...received: unknown[]): void {
    this.#executions.current()?.enter();
    requestGuard.enter(received);
  }

  /** `new X(…)` or `Error(…)`: gives the value, remembers an error as one that the app made, and watches a Hono app. */
  made(value: unknown): unknown {
    appErrors.made(value);
    honoApps.watch(value);
    return value;
  }

  /** The value of a `throw`. */
  thrown(value: unknown): unknown {
    appErrors.threw(value);
    return value;
  }

  /** The start of each `catch` and `finally` of the app: gives the error to the checker before the app can drop it. */
  caught(error: unknown): void {
    this.#executions.caught(error);
  }

  /** `Date.now()`: any moment in a check run, the replay clock in a replay. */
  now(): unknown {
    const execution = this.#executions.current();
    return execution ? new SymbolicInteger(execution.smt, execution.clock, undefined) : this.#clock.now();
  }

  /** `new Date(…)`. */
  date(...parts: unknown[]): unknown {
    const [first] = parts;
    const execution = this.#executions.current();
    if (parts.length === 0) return execution ? new SymbolicDate(execution.smt, execution.clock, undefined) : new Date(this.#clock.now());
    if (first instanceof SymbolicDate) return first;
    if (first instanceof SymbolicInteger && execution) return new SymbolicDate(execution.smt, first.term, first.scope);
    if (parts.some((part) => asSymbolic(part) !== undefined)) return refuse('new Date() with a symbolic part other than a number of milliseconds');
    return Reflect.construct(Date, parts);
  }

  /** A global from outside the app, such as `fetch`. */
  outside(name: string): unknown {
    return new Outside(name, this.#outside).standIn();
  }

  /** A proof must show that whole numbers stay exact. Only a run asks for that, so code that belongs to no run may not compute with them. */
  #binary(symbolic: Symbolic, operator: string, other: unknown, side: Side): unknown {
    if (symbolic instanceof SymbolicInteger && ROUNDING.has(operator)) this.#executions.open('whole-number arithmetic');
    return symbolic.binary(operator, other, side);
  }

  #decide(condition: SymbolicBoolean): boolean {
    return this.#executions.open('a condition').decide(condition.term);
  }

  /** The condition that a right side gives in a handler, when it gives one without a decision and without an act. An invariant and a filter need no trial. */
  #tried(right: () => unknown): SymbolicBoolean | boolean | undefined {
    const open = this.#executions.open('a condition');
    if (!(open instanceof OpenRun) || open.isOneCondition) return undefined;
    const value = open.attempt(right);
    return value instanceof SymbolicBoolean || typeof value === 'boolean' ? value : undefined;
  }

  #isOneCondition(left: SymbolicBoolean): boolean {
    this.#usable(left);
    return this.#executions.open('a condition').isOneCondition;
  }

  #usable(value: unknown): void {
    if (asSymbolic(value)) this.#executions.useValue();
    assertUsable(value);
    if ((typeof value === 'object' || typeof value === 'function') && value !== null && this.#outside.has(value)) refuse('the handler uses a value from outside the store');
  }
}

export const operators = new Operators(executions, replayClock, replayBudget);
