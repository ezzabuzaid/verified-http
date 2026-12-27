import { AsyncLocalStorage } from 'node:async_hooks';
import type { BoolTerm, IntTerm, Smt } from '../smt/smt.ts';

/** The checker met code that it cannot follow. The verdict for the route becomes "unknown". */
export class GaveUp extends Error {}

/** The same refusal, outside a run of a handler: for example inside an invariant. */
export class Unsupported extends Error {}

/**
 * The yes-or-no choices of one path through a piece of code.
 * A run follows the planned choices, then answers "yes" to each new question.
 * `next()` gives the plan for the path that differs in the last "yes".
 */
export class Decisions {
  readonly #planned: readonly boolean[];
  readonly #taken: boolean[] = [];

  constructor(planned: readonly boolean[] = []) {
    this.#planned = planned;
  }

  take(): boolean {
    const choice = this.#planned[this.#taken.length] ?? true;
    this.#taken.push(choice);
    return choice;
  }

  next(): Decisions | undefined {
    const lastYes = this.#taken.lastIndexOf(true);
    return lastYes === -1 ? undefined : new Decisions([...this.#taken.slice(0, lastYes), false]);
  }
}

/** Something that must hold at one point of a path, such as "this sum is still exact". */
export class Obligation {
  readonly description: string;
  readonly holds: BoolTerm;
  readonly path: readonly BoolTerm[];

  constructor(description: string, holds: BoolTerm, path: readonly BoolTerm[]) {
    this.description = description;
    this.holds = holds;
    this.path = path;
  }
}

/** A loop over the rows of a table answers the questions that depend on the current row. */
export interface RowDecider {
  decide(condition: BoolTerm): boolean;
  /** What is true of the current row on the current path through the body. */
  conditions(): readonly BoolTerm[];
}

/** One run of one handler along one path, on symbolic values. */
export class Execution {
  readonly clock: IntTerm;
  readonly smt: Smt;
  readonly #decisions: Decisions;
  readonly #path: BoolTerm[] = [];
  readonly #obligations: Obligation[] = [];
  #gaveUp: string | undefined;
  #failure: unknown;
  #rowDecider: RowDecider | undefined;
  readonly #context: BoolTerm[] = [];
  #plain = 0;
  #fuel = 1_000;
  #calls = 1_000;

  constructor(smt: Smt, decisions: Decisions, clock: IntTerm) {
    this.smt = smt;
    this.#decisions = decisions;
    this.clock = clock;
  }

  /** A condition on a symbolic value: take one side now; a later run takes the other side. */
  decide(condition: BoolTerm): boolean {
    if (this.#plain > 0) this.giveUp('a filter must be a plain condition, without "if" or "? :"');
    if (this.#rowDecider) return this.#rowDecider.decide(condition);
    const taken = this.#decisions.take();
    this.#path.push(taken ? condition : this.smt.not(condition));
    return taken;
  }

  /** A fact about the world of this run, such as "a new id is not in use". */
  assume(fact: BoolTerm): void {
    this.#path.push(fact);
  }

  oblige(description: string, holds: BoolTerm): void {
    this.#obligations.push(new Obligation(description, holds, [...this.#path, ...this.#context, ...(this.#rowDecider?.conditions() ?? [])]));
  }

  giveUp(reason: string): never {
    this.abandon(reason);
    throw new GaveUp(reason);
  }

  /** Records that the run cannot be followed, when there is no handler code to stop. */
  abandon(reason: string): void {
    this.#gaveUp ??= reason;
  }

  /** Runs a filter on a row that is known to exist. A filter may not ask a yes-or-no question. */
  plainly<Result>(rowExists: BoolTerm, work: () => Result): Result {
    this.#plain += 1;
    this.#context.push(rowExists);
    try {
      return work();
    } finally {
      this.#context.pop();
      this.#plain -= 1;
    }
  }

  /** While a loop over rows runs, it answers the questions. */
  hand(rowDecider: RowDecider | undefined): void {
    this.#rowDecider = rowDecider;
  }

  get inRowLoop(): boolean {
    return this.#rowDecider !== undefined;
  }

  /** One step of a loop. A loop that takes too many steps ends the run. */
  tick(): void {
    this.#fuel -= 1;
    if (this.#fuel < 0) this.giveUp('a loop ran for more than 1,000 steps');
  }

  /** The entry of one function of the app. The calls have their own limit, so a loop that is short enough may call a function in each turn. */
  enter(): void {
    this.#calls -= 1;
    if (this.#calls < 0) this.giveUp('the app called its functions more than 1,000 times in one run, as a deep or endless recursion does');
  }

  failed(error: unknown): void {
    this.#failure = error;
  }

  get failure(): unknown {
    return this.#failure;
  }

  get reasonGivenUp(): string | undefined {
    return this.#gaveUp;
  }

  get path(): readonly BoolTerm[] {
    return this.#path;
  }

  get obligations(): readonly Obligation[] {
    return this.#obligations;
  }

  nextDecisions(): Decisions | undefined {
    return this.#decisions.next();
  }
}

/** Finds the run that the current code belongs to, across every `await`. */
export class Executions {
  readonly #storage = new AsyncLocalStorage<Execution>();

  run<Result>(execution: Execution, work: () => Result): Result {
    return this.#storage.run(execution, work);
  }

  current(): Execution | undefined {
    return this.#storage.getStore();
  }
}

export const executions = new Executions();

/** Stops at code that the checker cannot follow. It never guesses. */
export function refuse(reason: string): never {
  const execution = executions.current();
  if (execution) execution.giveUp(reason);
  throw new Unsupported(reason);
}
