import { AsyncLocalStorage } from 'node:async_hooks';
import { types } from 'node:util';

/** One call of one handler or middleware, or a piece of work inside it. */
export class HandlerCall {
  /** Whether code of the app ran in this call. Until then only Hono ran in it. */
  isOfApp = false;
  /** The parts of the request that Hono read in this call. */
  readonly reads: Set<string>;
  /** The call that this one runs in. A handler runs in the call of the middleware whose `next()` started it. */
  readonly #outer: HandlerCall | undefined;
  #hasAnswered = false;

  constructor(outer: HandlerCall | undefined, reads: readonly string[]) {
    this.#outer = outer;
    this.reads = new Set(reads);
  }

  answered(): void {
    this.#hasAnswered = true;
  }

  /** Whether the handler of this call, or one around it, gave its answer. What still runs in the call is late work. */
  get hasAnswered(): boolean {
    return this.#hasAnswered || (this.#outer?.hasAnswered ?? false);
  }
}

/** Knows the handler that the current code works for, across every `await`. */
export class HandlerCalls {
  readonly #calls = new AsyncLocalStorage<HandlerCall>();

  current(): HandlerCall | undefined {
    return this.#calls.getStore();
  }

  /**
   * Runs work in a call of its own.
   * @param reads the parts of the request that Hono has read for this work
   */
  run<Result>(work: () => Result, ...reads: string[]): Result {
    return this.#calls.run(new HandlerCall(this.current(), reads), work);
  }

  /**
   * Runs a handler, a middleware or an error handler. The call has its answer as soon as the handler gives it, and not when Hono is done:
   * how many promise jobs Hono takes after that depends on the number of the middleware, so it must not decide what late work can still do.
   * @param answered hears of the answer
   */
  handle(work: () => unknown, answered: () => void): unknown {
    const call = new HandlerCall(this.current(), []);
    const end = (): void => {
      call.answered();
      answered();
    };
    try {
      const answer = this.#calls.run(call, work);
      if (types.isPromise(answer)) void answer.then(end, end);
      else end();
      return answer;
    } catch (error) {
      end();
      throw error;
    }
  }
}

export const handlerCalls = new HandlerCalls();
