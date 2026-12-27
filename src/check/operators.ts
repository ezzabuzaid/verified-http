import { RowSweep } from '../store/symbolic/row-sweep.ts';
import type { LoopFacts } from '../store/symbolic/row-sweep.ts';
import { assertUsable, asSymbolic } from '../symbolic/symbolic.ts';
import { SymbolicBoolean } from '../symbolic/symbolic-boolean.ts';
import { SymbolicDate } from '../symbolic/symbolic-date.ts';
import { SymbolicInteger } from '../symbolic/symbolic-integer.ts';
import { executions, refuse } from './execution.ts';
import type { Executions } from './execution.ts';
import { replayBudget, replayClock } from './manual-clock.ts';
import type { ManualClock, StepBudget } from './manual-clock.ts';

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

  constructor(runs: Executions, clock: ManualClock, budget: StepBudget) {
    this.#executions = runs;
    this.#clock = clock;
    this.#budget = budget;
  }

  op(operator: string, left: unknown, right: unknown): unknown {
    this.#usable(left);
    this.#usable(right);
    const symbolicLeft = asSymbolic(left);
    if (symbolicLeft) return symbolicLeft.binary(operator, right, 'left');
    const symbolicRight = asSymbolic(right);
    if (symbolicRight) return symbolicRight.binary(operator, left, 'right');
    const plain = PLAIN[operator];
    return plain ? plain(left, right) : refuse(`the operator "${operator}"`);
  }

  not(value: unknown): unknown {
    this.#usable(value);
    if (value instanceof SymbolicBoolean) return value.not();
    return asSymbolic(value) ? refuse('"!" on a value that is not a condition') : !value;
  }

  and(left: unknown, right: () => unknown): unknown {
    this.#usable(left);
    if (left instanceof SymbolicBoolean) return left.and(right());
    return asSymbolic(left) ? refuse('"&&" on a value that is not a condition') : left && right();
  }

  or(left: unknown, right: () => unknown): unknown {
    this.#usable(left);
    if (left instanceof SymbolicBoolean) return left.or(right());
    return asSymbolic(left) ? refuse('"||" on a value that is not a condition') : left || right();
  }

  /** The condition of an `if`, a `? :` or a loop. */
  branch(condition: unknown): boolean {
    this.#usable(condition);
    if (condition instanceof SymbolicBoolean) return (this.#executions.current() ?? refuse('an invariant must be a plain condition, without "if" or "? :"')).open('a condition').decide(condition.term);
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

  /** The entry of a function of the app. Only a check run counts it: the functions of a file also run while it loads, and an invariant is a function too. */
  enter(): void {
    this.#executions.current()?.enter();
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

  #usable(value: unknown): void {
    if (asSymbolic(value)) this.#executions.current()?.open('a value of the request or of a row');
    assertUsable(value);
    if ((typeof value === 'object' || typeof value === 'function') && value !== null && this.#outside.has(value)) refuse('the handler uses a value from outside the store');
  }
}

export const operators = new Operators(executions, replayClock, replayBudget);
