import { types } from 'node:util';
import { sweepOf, SweptRows } from '../store/symbolic/swept-rows.ts';
import { assertUsable, asSymbolic } from '../symbolic/symbolic.ts';
import type { Side, Symbolic } from '../symbolic/symbolic.ts';
import { SymbolicBoolean } from '../symbolic/symbolic-boolean.ts';
import { SymbolicDate } from '../symbolic/symbolic-date.ts';
import { SymbolicInteger } from '../symbolic/symbolic-integer.ts';
import { appErrors } from './app-errors.ts';
import { callGuard, Deciding, Listed, Unfollowed, Working } from './call-guard.ts';
import type { CallGuard, Outcome } from './call-guard.ts';
import type { Reading } from './callback-functions.ts';
import { Callee } from './callee.ts';
import { errorClasses } from './contents.ts';
import { executions, OpenRun, refuse } from './execution.ts';
import type { Executions } from './execution.ts';
import { honoApps } from './hono-apps.ts';
import { replayBudget, replayClock } from './manual-clock.ts';
import type { ManualClock, StepBudget } from './manual-clock.ts';
import { ownObjects } from './own-objects.ts';
import { promiseFunctions } from './promise-functions.ts';
import type { PromiseFunctions } from './promise-functions.ts';
import { requestGuard } from './request-guard.ts';
import { rowTurns } from './row-turns.ts';
import type { RowTurn } from './row-turns.ts';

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

const errors: ReadonlySet<unknown> = new Set(errorClasses);

const thenOf = Promise.prototype.then;

/**
 * Handles the failure of each promise that a refused call got, such as the `work` of `work.catch(…)` or of `Promise.all([work])`.
 * The refused call would have handled it. Without this, Node.js reports a failure that nothing handles, and in code of the module that ends the whole check.
 */
function handleFailures(values: readonly unknown[]): void {
  for (const value of values) if (types.isPromise(value)) void Reflect.apply(thenOf, value, [undefined, () => {}]);
}

/** What stands before the arguments: `a.b` of `a.b(…)`. */
function calleeOf(text: string): string {
  return text.slice(0, Math.max(text.lastIndexOf('('), text.lastIndexOf('`…`')));
}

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
  readonly #guard: CallGuard;
  readonly #promises: PromiseFunctions;
  readonly #outside = new WeakSet<object>();
  /** The left side that `goesOn` stopped at, or the value that `isMissing` looked at. `kept` is the very next call, so one place is enough. */
  #kept: unknown;

  constructor(runs: Executions, clock: ManualClock, budget: StepBudget, guard: CallGuard, promises: PromiseFunctions) {
    this.#executions = runs;
    this.#clock = clock;
    this.#budget = budget;
    this.#guard = guard;
    this.#promises = promises;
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

  /** The turn of a loop over rows that runs now. It stands at the start of a function or of a body that has a variable, so it is the turn that made the variable. */
  turn(): RowTurn | undefined {
    return rowTurns.current();
  }

  /**
   * Stands in front of a write to a variable that can be older than the turn of a loop over rows: `count += 1` is `($.changes('changes the variable "count"', turn), count = …)`.
   * @param madeIn the turn that made the variable. Nothing stands for a variable that no turn made, or whose turn is not known.
   */
  changes(write: string, madeIn?: RowTurn): void {
    const turn = rowTurns.current();
    if (turn && madeIn !== turn) this.#executions.changeOutsideTurn(write);
  }

  /** The object of a property or an element that is written: `o.a = 1` is `$.changed('changes the property "a"', o).a = 1`. In a loop over rows only the turn that made the object may change it. */
  changed<Value>(write: string, object: Value): Value {
    const turn = rowTurns.current();
    if (turn && !ownObjects.isMadeIn(turn, object)) this.#executions.changeOutsideTurn(write);
    return object;
  }

  /** The condition of an `if`, a `? :` or a loop. */
  branch(condition: unknown): boolean {
    this.#usable(condition);
    if (condition instanceof SymbolicBoolean) return this.#decide(condition);
    return asSymbolic(condition) ? refuse('a condition on a value that is not true or false') : Boolean(condition);
  }

  /** The thing that a `for…of` loop reads. */
  iterate(iterable: unknown): unknown {
    return iterable instanceof SweptRows ? sweepOf(iterable).rows(rowTurns) : iterable;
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

  /** The function `f` of the call `f(…)`. */
  callee(called: unknown): Callee {
    return new Callee(called, undefined, undefined);
  }

  /** The function and the receiver of the call `o.m(…)` or `o[k](…)`. */
  method(receiver: any, key: any): Callee {
    return new Callee(receiver[key], receiver, key);
  }

  /** The function and the receiver of the call `o.#m(…)`. Only the code of the class can read it. */
  privateMethod<Receiver>(receiver: Receiver, read: (receiver: Receiver) => unknown): Callee {
    return new Callee(read(receiver), receiver, undefined);
  }

  /** The function of the call `super.m(…)`. Its receiver is `this`. */
  superMethod(receiver: unknown, called: unknown): Callee {
    return new Callee(called, receiver, undefined);
  }

  /**
   * A call of the app: `o.m(a)` is `call('o.m(…)', method(o, 'm'), [a])`.
   * @param text the call as the user wrote it. A reason names it.
   */
  call(text: string, callee: Callee, parameters: readonly unknown[]): unknown {
    const { called, receiver } = callee;
    let given = parameters;
    // A stand-in for something outside the app refuses for itself, and names what it stands for.
    if (this.#executions.followed() && !this.#isOutside(called)) {
      const outcome = this.#guard.call(text, callee, parameters);
      try {
        this.#follow(text, outcome);
      } catch (error) {
        handleFailures([receiver, ...parameters.flat()]);
        throw error;
      }
      if (outcome instanceof Deciding) given = this.#decided(outcome.reads, parameters);
    }
    if (typeof called !== 'function') throw new TypeError(`${calleeOf(text)} is not a function`);
    const value = rowTurns.keep(() => this.#promises.call(called, receiver, given));
    ownObjects.result(called, value);
    return errors.has(called) ? this.#remembered(value) : value;
  }

  /** `new X(a)` is `construct('new X(…)', X, [a])`. */
  construct(text: string, called: unknown, parameters: readonly unknown[]): unknown {
    if (this.#executions.followed() && !this.#isOutside(called)) this.#follow(text, this.#guard.construct(text, called, parameters));
    if (typeof called !== 'function') throw new TypeError(`${calleeOf(text).replace('new ', '')} is not a constructor`);
    if (called === Promise) return this.#promises.construct(parameters);
    const value: unknown = Reflect.construct(called, parameters);
    ownObjects.result(called, value);
    return this.#remembered(value);
  }

  /** A list or an object that code in a function writes out: `[a, b]` is `made([a, b])`. */
  made<Value>(value: Value): Value {
    ownObjects.add(value);
    return value;
  }

  /**
   * The arguments of a function that reads each result of its callback, such as `filter`, with a callback whose results are known.
   * JavaScript takes any object for true, so an unknown result must be decided before JavaScript reads it: each answer is a path of its own, as in an `if`.
   */
  #decided(reads: Reading, [callback, ...rest]: readonly unknown[]): readonly unknown[] {
    const operators = this;
    const decided = function (this: unknown, ...all: unknown[]): unknown {
      return operators.#read(reads, typeof callback === 'function' ? Reflect.apply(callback, this, all) : callback);
    };
    return [decided, ...rest];
  }

  #read(reads: Reading, result: unknown): unknown {
    if (reads === 'a condition') return this.branch(result);
    if (reads === 'a list') return result instanceof SweptRows ? refuse('flatMap() takes the rows of where() apart, and their number is not known') : result;
    return this.#order(result);
  }

  /** What the comparer of a sort gave. Of an unknown number only the sign is decided, because a sort reads nothing else. */
  #order(result: unknown): unknown {
    if (!asSymbolic(result)) {
      if (typeof result === 'number' || result === undefined) return result;
      // JavaScript makes a number of anything else. With a `valueOf` of the app that number can be an unknown one, and only JavaScript would see it.
      return refuse(`the comparer of a sort must give a number, but it gives ${result === null ? 'null' : `a value of the type "${typeof result}"`}${this.#executions.place()}`);
    }
    if (this.branch(this.op('<', result, 0))) return -1;
    return this.branch(this.op('>', result, 0)) ? 1 : 0;
  }

  /**
   * The arguments of `super(…)`. Only the constructor itself can call it: `super(a)` is `super(...parent('super(…)', new.target, [a]))`.
   * @param made the class behind `new`
   */
  parent(text: string, made: Function, parameters: readonly unknown[]): readonly unknown[] {
    if (this.#executions.followed()) this.#follow(text, this.#guard.parent(text, made, parameters));
    return parameters;
  }

  /** The arguments of the function of a tagged template. JavaScript makes the first one, once for each place in the code. */
  strings(strings: TemplateStringsArray, ...values: unknown[]): readonly unknown[] {
    return [strings, ...values];
  }

  /** The file of an `import(…)`. Its module could do anything, so only code that no run goes through may load one. */
  imported(text: string, specifier: unknown): unknown {
    if (this.#executions.followed()) this.#follow(text, new Unfollowed(text));
    return specifier;
  }

  /** Whether an optional chain such as `a?.b()` ends at this value. When it goes on, `kept` gives the value: `isMissing(a) ? undefined : call('a?.b()', method(kept(), 'b'), [])`. */
  isMissing(value: unknown): boolean {
    this.#kept = value;
    return value === undefined || value === null;
  }

  /** Whether the optional call `o.m?.(…)` calls nothing. A value of the checker lacks the methods of the value that it stands for, so there the call is refused. */
  isMissingCallee(text: string, callee: Callee): boolean {
    this.#kept = callee;
    const isMissing = callee.called === undefined || callee.called === null;
    if (isMissing && this.#executions.followed()) this.#follow(text, this.#guard.call(text, callee, []));
    return isMissing;
  }

  /** Acts on what the guard says about a call. */
  #follow(text: string, outcome: Outcome): void {
    if (outcome instanceof Unfollowed) this.#executions.refuse(`the call of ${outcome.call}${this.#executions.place()}: the checker has no model for it`);
    const code = this.#executions.followed();
    if (!code) return;
    if ((outcome instanceof Listed || outcome instanceof Deciding) && outcome.changes) this.#executions.change(code, `calls ${text}, which changes ${outcome.changes}`);
    if (outcome instanceof Working) this.#executions.change(code, `calls ${text}, which starts or ends work that can go on after it`);
  }

  /** Remembers an error as one that the app made, and watches a Hono app. */
  #remembered(value: unknown): unknown {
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
    if (this.#isOutside(value)) refuse('the handler uses a value from outside the store');
  }

  /** Whether a value stands for something outside the app. */
  #isOutside(value: unknown): boolean {
    return (typeof value === 'object' || typeof value === 'function') && value !== null && this.#outside.has(value);
  }
}

export const operators = new Operators(executions, replayClock, replayBudget, callGuard, promiseFunctions);
