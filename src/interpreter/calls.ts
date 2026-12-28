import { describeError } from '../check/ending.ts';
import { executions, refuse } from '../check/execution.ts';
import { ages } from './ages.ts';
import type { Moment } from './ages.ts';
import { Thrown } from './completion.ts';
import { moduleState } from './module-state.ts';
import type { StateItem } from './module-state.ts';
import { Pending } from './pending.ts';
import type { Result } from './pending.ts';
import { ConditionFrame, TurnFrame } from './row-frames.ts';
import type { RowFrame } from './row-frames.ts';
import type { Line } from './tree.ts';

/** How many calls and turns of a loop an invariant may take. A run of a handler counts its own. */
const MOST_STEPS = 1_000;

/**
 * How many functions of the app can run inside each other. Each one takes room on the stack of the host, and a stack that is full ends the process or looks like an error of the app.
 * Measured on Node.js 26.15 with its usual stack, in new processes, for async functions that await each other: 306 calls of one expression, and 107 calls with an `if`, a `for`, a `try` and a `switch` in each. So this keeps half free.
 */
const DEEPEST_CALL = 50;

/** Whether an error says that the stack of the host is full. The interpreter needs more of it than the app would, so this is no error of the app. */
export function isFullStack(error: unknown): boolean {
  return error instanceof RangeError && error.message === 'Maximum call stack size exceeded';
}

/** What Hono calls a function of the app for. */
export type Role = 'handler' | 'middleware' | 'error handler' | 'notFound handler';

/** One call of a function of the app. It knows each promise that its code got from a call and that is still closed: neither awaited nor returned. */
export class Frame {
  /** Nothing for a function that the app itself calls, such as a helper. */
  readonly role: Role | undefined;
  readonly #closed = new Set<Pending>();

  constructor(role?: Role) {
    this.role = role;
  }

  /** The code of this call called an async function. */
  add(pending: Pending): void {
    this.#closed.add(pending);
  }

  /** The promise is awaited or returned. */
  protected take(pending: Pending): void {
    if (!this.#closed.delete(pending)) throw new TypeError('the interpreter opens a promise that this call did not get');
  }

  get hasClosed(): boolean {
    return this.#closed.size > 0;
  }

  /** In JavaScript the work behind a closed promise can still go on, and it can still read what is older than the promise. */
  isReadLater(madeAt: Moment): boolean {
    return this.#closed.values().some((pending) => madeAt < pending.madeAt);
  }

  /** A statement or the whole call ends here. In JavaScript the code goes on, and the work behind a closed promise goes on beside it. */
  assertAllOpen(line: Line): void {
    if (this.hasClosed) refuse(`a promise is neither awaited nor returned when its statement ends${line.describe()}`);
  }
}

/** One call of an async function. */
export class AsyncFrame extends Frame {
  readonly #startedAt: Moment = ages.next();
  #hasAwaited = false;
  #changedOlder = false;

  /**
   * The code waits here. JavaScript lets other code run until it goes on.
   * @param pendings each promise that this `await` opens
   */
  await(pendings: readonly Pending[], line: Line): void {
    for (const pending of pendings) this.take(pending);
    if (this.hasClosed) refuse(`an "await" stands where another promise is not awaited yet${line.describe()}`);
    this.#hasAwaited = true;
  }

  /** The promise of this call takes the result of another promise. */
  return(pending: Pending): void {
    this.take(pending);
  }

  /**
   * The code of this call, or of a call inside it, changes something.
   * Before the first `await` nothing else runs, so the change stands where it is written. After it, the code that called may have gone on.
   */
  change(madeAt: Moment, what: string, line: Line): void {
    if (madeAt > this.#startedAt) return;
    if (this.#hasAwaited) refuse(`after an "await", an async function changes ${what}, which is older than its call${line.describe()}`);
    this.#changedOlder = true;
  }

  /**
   * The code of this call, or of a call inside it, writes to the store or to the values of the context. Every call can see that.
   * It may stand after an `await`: whoever runs beside this call finds the mark in its promise.
   */
  changeShared(): void {
    this.#changedOlder = true;
  }

  end(result: Result): Pending {
    return new Pending(result, this.#changedOlder);
  }
}

/** The calls of the app that run now, and the pieces of code in them that run once for all rows. */
class Calls {
  readonly #frames: Frame[] = [];
  readonly #rowFrames: RowFrame[] = [];
  /** The calls and the turns that the invariant which runs now may still take. */
  #stepsLeft = 0;

  /** @param line where the code of the function stands */
  run(frame: Frame, work: () => unknown, line: Line): unknown {
    const execution = executions.current();
    const { steps } = moduleState;
    const isOutermost = this.#frames.length === 0;
    if (isOutermost) this.#stepsLeft = MOST_STEPS;
    if (steps) steps.countCall(line);
    else if (execution) execution.enter();
    else if (!isOutermost && !this.#countForInvariant()) refuse('code that belongs to no run of a handler calls a function of the app, and nothing counts its calls');
    // A reason about a module is about the whole app, so it has a line. The reason about a run belongs to its route.
    if (this.#frames.length === DEEPEST_CALL) refuse(`the app called its functions more than ${DEEPEST_CALL} deep, as an endless recursion does${steps ? line.describe() : ''}`);
    this.#frames.push(frame);
    try {
      return work();
    } catch (error) {
      // One call can need more room than the measured ones, such as an expression inside hundreds of others. The outermost call has room again.
      if (isOutermost && isFullStack(error)) return refuse(`the code of the app is nested too deep for the interpreter${steps ? line.describe() : ''}`);
      throw error;
    } finally {
      this.#frames.pop();
    }
  }

  /** The call whose code runs now. The check itself calls a handler, and the handler has no such call around it. */
  get current(): Frame | undefined {
    return this.#frames.at(-1);
  }

  /** The role of the code that runs now. A helper works for the nearest function below it that Hono called: `c.notFound()` in a handler starts a function with a role of its own. */
  get role(): Role | undefined {
    return this.#frames.findLast(({ role }) => role !== undefined)?.role;
  }

  /** The call of an async function whose own code runs now. The reader refuses an `await` anywhere else. */
  get async(): AsyncFrame {
    const { current } = this;
    if (current instanceof AsyncFrame) return current;
    throw new TypeError('the interpreter awaits in a function that is not async');
  }

  /** One turn of a loop begins. A loop that takes too many ends the run with the limit as its reason. */
  countTurn(line: Line): void {
    const execution = executions.current();
    const { steps } = moduleState;
    if (steps) steps.countTurn(line);
    else if (execution) execution.tick();
    else if (!this.#countForInvariant()) refuse(`code that belongs to no run of a handler runs a loop, and nothing counts its turns${line.describe()}`);
  }

  /**
   * An error of the app reached a `catch` or a `finally`. Code can go on there as in JavaScript, but not in an invariant: it needs no error.
   * An invariant that turns a mistake of its own into `false` would say that no row exists, and as an assumption that hides the bugs of every route.
   */
  caught({ value }: Thrown, line: Line): void {
    if (executions.followed() === 'an invariant') refuse(`an error reached a "catch" or a "finally" of the invariant (${describeError(value)})${line.describe()}`);
  }

  /** Takes one of the steps of the invariant that runs now. Gives false when none runs. */
  #countForInvariant(): boolean {
    if (executions.followed() !== 'an invariant') return false;
    this.#stepsLeft -= 1;
    if (this.#stepsLeft < 0) refuse(`an invariant took more than ${MOST_STEPS} calls and turns of a loop`);
    return true;
  }

  /**
   * Runs code that must be one condition for all rows. An error of the app in it is refused: JavaScript meets it only for the rows that it runs the code for.
   * @param line where the code stands
   */
  compute(frame: ConditionFrame, work: () => unknown, line: Line): unknown {
    const end = this.#enter(frame);
    try {
      return work();
    } catch (error) {
      if (error instanceof Thrown) return frame.refuseTo(`ends with an error (${describeError(error.value)})`, line);
      throw error;
    } finally {
      end();
    }
  }

  /** A turn of a loop over rows begins: `RowSweep` says when, and when it ends. */
  begin(): { end(): void } {
    return { end: this.#enter(new TurnFrame()) };
  }

  #enter(frame: RowFrame): () => void {
    this.#rowFrames.push(frame);
    return () => {
      if (this.#rowFrames.pop() !== frame) throw new TypeError('the interpreter ends a turn or a filter inside which another one still runs');
    };
  }

  /** The filter, the invariant or the right side that runs now. It takes no decision. */
  get #condition(): ConditionFrame | undefined {
    return this.#rowFrames.findLast((frame) => frame instanceof ConditionFrame);
  }

  /** Whether the code that runs now is one condition for all rows, so `&&` and `||` in it are one condition too. */
  get isOneCondition(): boolean {
    return this.#condition !== undefined;
  }

  /**
   * Something starts whose answer JavaScript gives later. A condition for all rows cannot wait.
   * @param act what the code does, such as `calls an async function`
   */
  startWork(act: string, line: Line): void {
    this.#condition?.refuseTo(act, line);
  }

  /** A function of the app calls `next()`. A real request calls it once for each row of a loop over rows, and never for an empty table. */
  goOn(line: Line): void {
    this.startWork('calls next()', line);
    if (this.#rowFrames.length > 0) refuse(`a loop over rows calls next(), and the check runs the body of the loop once for all rows${line.describe()}`);
  }

  /** The app writes to the store. What the store allows inside a loop over rows is its own decision. */
  changeStore(): void {
    for (const frame of this.#frames) if (frame instanceof AsyncFrame) frame.changeShared();
  }

  /**
   * The app changes the values of the context with `c.set()`. After an `await` that is the normal form of a middleware, so it is no refusal by itself as in `change`.
   * `c.set()` gives no promise that could carry the mark of a write, so a promise that waits already is a refusal here.
   * @param madeAt when the context was made
   */
  changeContext(madeAt: Moment, line: Line): void {
    const what = 'the values of the context';
    this.#changeInRows(madeAt, what, line);
    for (const frame of this.#frames) if (frame instanceof AsyncFrame) frame.changeShared();
    this.#assertNobodyWaits(madeAt, what, line);
  }

  /**
   * The app changes a variable, a list or an object. It is refused when code that JavaScript runs beside this code can see the change too early or too late,
   * and when the code that changes it runs once for all rows and did not make it. A request may change nothing that a module made.
   * @param what what changes, as a reason names it
   * @param state what is known of it when a module made it
   */
  change(madeAt: Moment, what: string, line: Line, state: StateItem | undefined): void {
    if (state) moduleState.change(state, line);
    this.#changeInRows(madeAt, what, line);
    for (const frame of this.#frames) if (frame instanceof AsyncFrame) frame.change(madeAt, what, line);
    this.#assertNobodyWaits(madeAt, what, line);
  }

  /** Code that runs once for all rows changes only what it made itself. */
  #changeInRows(madeAt: Moment, what: string, line: Line): void {
    for (const frame of this.#rowFrames.toReversed()) frame.change(madeAt, what, line);
  }

  /** The work behind a promise that waits can read what changes, and JavaScript runs that work later. */
  #assertNobodyWaits(madeAt: Moment, what: string, line: Line): void {
    if (this.#frames.some((frame) => frame.isReadLater(madeAt))) refuse(`while a promise is not awaited yet, the code changes ${what}, which is older than the promise${line.describe()}`);
  }
}

export const calls = new Calls();
