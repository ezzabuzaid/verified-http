import { executions, refuse } from '../check/execution.ts';
import { ages } from './ages.ts';
import type { Moment } from './ages.ts';
import { Pending } from './pending.ts';
import type { Result } from './pending.ts';
import type { Line } from './tree.ts';

/**
 * How many functions of the app can run inside each other. Each one takes room on the stack of the host, and a stack that is full ends the process or looks like an error of the app.
 * Measured on Node.js 26.15 with its usual stack, in new processes, for async functions that await each other: 306 calls of one expression, and 107 calls with an `if`, a `for`, a `try` and a `switch` in each. So this keeps half free.
 */
const DEEPEST_CALL = 50;

/** Whether an error says that the stack of the host is full. The interpreter needs more of it than the app would, so this is no error of the app. */
export function isFullStack(error: unknown): boolean {
  return error instanceof RangeError && error.message === 'Maximum call stack size exceeded';
}

/** One call of a function of the app. It knows each promise that its code got from a call and that is still closed: neither awaited nor returned. */
export class Frame {
  readonly #closed = new Set<Pending>();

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

  end(result: Result): Pending {
    return new Pending(result, this.#changedOlder);
  }
}

/** The calls of the app that run now. */
class Calls {
  readonly #frames: Frame[] = [];

  run(frame: Frame, work: () => unknown): unknown {
    const execution = executions.current();
    const isOutermost = this.#frames.length === 0;
    if (execution) execution.enter();
    else if (!isOutermost) refuse('code that belongs to no run of a handler calls a function of the app, and nothing counts its calls');
    if (this.#frames.length === DEEPEST_CALL) refuse(`the app called its functions more than ${DEEPEST_CALL} deep, as an endless recursion does`);
    this.#frames.push(frame);
    try {
      return work();
    } catch (error) {
      // One call can need more room than the measured ones, such as an expression inside hundreds of others. The outermost call has room again.
      if (isOutermost && isFullStack(error)) return refuse('the code of the app is nested too deep for the interpreter');
      throw error;
    } finally {
      this.#frames.pop();
    }
  }

  /** The call whose code runs now. The check itself calls a handler, and the handler has no such call around it. */
  get current(): Frame | undefined {
    return this.#frames.at(-1);
  }

  /** The call of an async function whose own code runs now. The reader refuses an `await` anywhere else. */
  get async(): AsyncFrame {
    const { current } = this;
    if (current instanceof AsyncFrame) return current;
    throw new TypeError('the interpreter awaits in a function that is not async');
  }

  /**
   * The app changes a variable, a list or an object. It is refused when code that JavaScript runs beside this code can see the change too early or too late.
   * @param what what changes, as a reason names it
   */
  change(madeAt: Moment, what: string, line: Line): void {
    for (const frame of this.#frames) if (frame instanceof AsyncFrame) frame.change(madeAt, what, line);
    if (this.#frames.some((frame) => frame.isReadLater(madeAt))) refuse(`while a promise is not awaited yet, the code changes ${what}, which is older than the promise${line.describe()}`);
  }
}

export const calls = new Calls();
