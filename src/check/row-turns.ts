import { AsyncLocalStorage } from 'node:async_hooks';

/** One turn of a loop over the rows of a table: its body, on the one row that stands for all rows, along one path. */
export class RowTurn {
  #isOver = false;

  end(): void {
    this.#isOver = true;
  }

  /** Whether the body is done. What still runs in this turn is work that the body did not wait for. */
  get isOver(): boolean {
    return this.#isOver;
  }
}

/**
 * Knows the turn that the current code belongs to, across every `await`.
 * The loop alone does not tell it: while a body waits, other code of the handler can run, and work that a body left behind can run after the loop.
 */
export class RowTurns {
  readonly #turns = new AsyncLocalStorage<RowTurn | undefined>();

  current(): RowTurn | undefined {
    return this.#turns.getStore();
  }

  /** The code from here on belongs to a new turn, until that ends. The body of a loop stands in the function of the app, so it cannot run as a function of its own. */
  begin(): { end(): void } {
    const outer = this.current();
    const turn = new RowTurn();
    this.#turns.enterWith(turn);
    return {
      end: () => {
        turn.end();
        this.resume(outer);
      },
    };
  }

  /** The code from here on belongs to this turn, or to none. */
  resume(turn: RowTurn | undefined): void {
    this.#turns.enterWith(turn);
  }

  /** Runs a function. The code after it belongs to the same turn as before, also when a loop in the function has begun a turn and waits in it. */
  keep<Result>(work: () => Result): Result {
    const turn = this.current();
    try {
      return work();
    } finally {
      if (this.current() !== turn) this.resume(turn);
    }
  }
}

export const rowTurns = new RowTurns();
