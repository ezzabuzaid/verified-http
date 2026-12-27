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

/** What code asks about a symbolic value while the checker follows it. A run of a handler and the evaluation of an invariant answer in their own way. */
export interface Followed {
  /** Takes one side of a condition, or refuses. */
  decide(condition: BoolTerm): boolean;
  /** Says that a proof needs this to hold here. */
  oblige(description: string, holds: BoolTerm): void;
  /** Whether the code is one condition for all rows. It cannot take a decision, so both sides of `&&` and `||` become one condition. */
  readonly isOneCondition: boolean;
}

/** What a run does at one moment: it runs the code of the handler, it tries a right side that should not act, or it runs a filter. */
type Stage =
  | { readonly name: 'handler' }
  | { readonly name: 'trial' }
  /** The filter runs on rows that are known to exist. */
  | { readonly name: 'filter'; readonly rowsExist: readonly BoolTerm[] };

/** Ends a trial: the code needs a decision, or it reached a function of the app. */
class TrialEnded extends Error {}

/**
 * What a handler may do with its run: it takes decisions, and it adds facts.
 * Only `Execution.open` gives it, and only until the handler answers. So ask for it at each use, and never keep it.
 */
export class OpenRun implements Followed {
  readonly path: BoolTerm[] = [];
  readonly obligations: Obligation[] = [];
  readonly #execution: Execution;
  readonly #decisions: Decisions;
  #rowDecider: RowDecider | undefined;
  #stage: Stage = { name: 'handler' };

  constructor(execution: Execution, decisions: Decisions) {
    this.#execution = execution;
    this.#decisions = decisions;
  }

  /** A condition on a symbolic value: take one side now; a later run takes the other side. */
  decide(condition: BoolTerm): boolean {
    if (this.#stage.name === 'filter') this.#execution.giveUp('a filter must be a plain condition, without "if", "? :" or a write behind "&&" or "||"');
    if (this.#stage.name === 'trial') throw new TrialEnded();
    if (this.#rowDecider) return this.#rowDecider.decide(condition);
    const taken = this.#decisions.take();
    this.path.push(taken ? condition : this.#execution.smt.not(condition));
    return taken;
  }

  /** A fact about the world of this run, such as "a new id is not in use". */
  assume(fact: BoolTerm): void {
    this.path.push(fact);
  }

  oblige(description: string, holds: BoolTerm): void {
    this.obligations.push(new Obligation(description, holds, [...this.path, ...this.#rowsExist, ...(this.#rowDecider?.conditions() ?? [])]));
  }

  /** Runs a filter on a row that is known to exist. A filter may not ask a yes-or-no question. */
  plainly<Result>(rowExists: BoolTerm, work: () => Result): Result {
    const outer = this.#stage;
    this.#stage = { name: 'filter', rowsExist: [...this.#rowsExist, rowExists] };
    try {
      return work();
    } finally {
      this.#stage = outer;
    }
  }

  /**
   * Runs code that should not act, before it is known whether JavaScript runs it.
   * Gives nothing when the code needs a decision, throws, or reaches a function of the app, such as a getter: the trial ends before the first statement of that function.
   */
  attempt(work: () => unknown): unknown {
    const outer = this.#stage;
    this.#stage = { name: 'trial' };
    try {
      return work();
    } catch (error) {
      if (error instanceof GaveUp) throw error;
      // Nothing is lost: the code runs again on the paths where JavaScript runs it, and it throws there.
      return undefined;
    } finally {
      this.#stage = outer;
    }
  }

  /** A function of the app starts. It can act, so it ends a trial. */
  enter(): void {
    if (this.#stage.name === 'trial') throw new TrialEnded();
  }

  /** While a loop over rows runs, it answers the questions. */
  hand(rowDecider: RowDecider | undefined): void {
    this.#rowDecider = rowDecider;
  }

  get isOneCondition(): boolean {
    return this.#stage.name === 'filter';
  }

  get inRowLoop(): boolean {
    return this.#rowDecider !== undefined;
  }

  /** That the rows of the filters that run now exist. */
  get #rowsExist(): readonly BoolTerm[] {
    return this.#stage.name === 'filter' ? this.#stage.rowsExist : [];
  }
}

/** An invariant is one condition for all rows. The rules of whole numbers do not hold a proof back here: no request computes these values. */
class OpenInvariant implements Followed {
  readonly isOneCondition = true;

  decide(): never {
    return refuse('an invariant must be a plain condition, without "if", "? :" or a write behind "&&" or "||"');
  }

  oblige(): void {}
}

/** One evaluation of one invariant. Code that it started and that goes on after it is not part of it. */
class InvariantEvaluation {
  #open: OpenInvariant | undefined = new OpenInvariant();

  open(use: string): OpenInvariant {
    return this.#open ?? refuseStranger(use);
  }

  close(): void {
    this.#open = undefined;
  }
}

/**
 * One run of one handler along one path, on symbolic values.
 * The run is open until the handler answers. A real host keeps the writes at that moment and refuses each later use of the store, so a closed run refuses it too.
 */
export class Execution {
  readonly clock: IntTerm;
  readonly smt: Smt;
  readonly #decisions: Decisions;
  readonly #run: OpenRun;
  /** The one way to the run. An answer replaces it with a way that refuses. */
  #way: (use: string) => OpenRun = () => this.#run;
  #gaveUp: string | undefined;
  #failure: unknown;
  #fuel = 1_000;
  #calls = 1_000;

  constructor(smt: Smt, decisions: Decisions, clock: IntTerm) {
    this.smt = smt;
    this.#decisions = decisions;
    this.#run = new OpenRun(this, decisions);
    this.clock = clock;
  }

  /**
   * The run, for the handler and for everything that works for it. After the answer it gives the run up and throws.
   * @param use what the handler uses, such as `a condition`. The reason names it.
   */
  open(use: string): OpenRun {
    return this.#way(use);
  }

  /** The handler answered, or it can only wait. What it does from now on is not part of the request. */
  close(): void {
    // A loop writes at its end, for all rows at once. A real loop has changed some of the rows by now.
    if (this.#run.inRowLoop) this.abandon('the handler answered before its loop over the rows of a table ended');
    this.#way = (use) => this.giveUp(`the handler went on working after it answered: it used ${use}`);
  }

  giveUp(reason: string): never {
    this.abandon(reason);
    throw new GaveUp(reason);
  }

  /** Records that the run cannot be followed, when there is no handler code to stop. */
  abandon(reason: string): void {
    this.#gaveUp ??= reason;
  }

  /** One step of a loop. A loop that takes too many steps ends the run. Late work counts too, because it can also have no end. */
  tick(): void {
    this.#fuel -= 1;
    if (this.#fuel < 0) this.giveUp('a loop ran for more than 1,000 steps');
  }

  /** The entry of one function of the app. The calls have their own limit, so a loop that is short enough may call a function in each turn. */
  enter(): void {
    this.#run.enter();
    this.#calls -= 1;
    if (this.#calls < 0) this.giveUp('the app called its functions more than 1,000 times in one run, as a deep or endless recursion does');
  }

  /** The handler threw. A refusal of code outside the run, such as a worker that gave its error to the handler, ends the run here. */
  failed(error: unknown): void {
    if (error instanceof Unsupported) this.abandon(error.message);
    this.#failure = error;
  }

  get failure(): unknown {
    return this.#failure;
  }

  get reasonGivenUp(): string | undefined {
    return this.#gaveUp;
  }

  get path(): readonly BoolTerm[] {
    return this.#run.path;
  }

  get obligations(): readonly Obligation[] {
    return this.#run.obligations;
  }

  nextDecisions(): Decisions | undefined {
    return this.#decisions.next();
  }
}

/** Finds the run or the invariant that the current code belongs to, across every `await`. Code can belong to neither: a worker that the module of an app started. */
export class Executions {
  readonly #storage = new AsyncLocalStorage<Execution | InvariantEvaluation>();

  run<Result>(execution: Execution, work: () => Result): Result {
    return this.#storage.run(execution, work);
  }

  /** Evaluates an invariant on symbolic values. */
  evaluate<Result>(invariant: () => Result): Result {
    const evaluation = new InvariantEvaluation();
    try {
      return this.#storage.run(evaluation, invariant);
    } finally {
      evaluation.close();
    }
  }

  /** The run that the current code belongs to. Nothing is there for an invariant, a replay, a module that loads and a worker, so its absence does not say which of them runs. */
  current(): Execution | undefined {
    const current = this.#storage.getStore();
    return current instanceof Execution ? current : undefined;
  }

  /**
   * The run or the invariant that the current code belongs to. It refuses code that belongs to neither.
   * @param use what the code uses, such as `a condition`. The reason names it.
   */
  open(use: string): OpenRun | OpenInvariant {
    return this.#storage.getStore()?.open(use) ?? refuseStranger(use);
  }
}

export const executions = new Executions();

function refuseStranger(use: string): never {
  return refuse(`code that belongs to no run of a handler used ${use}`);
}

/** Stops at code that the checker cannot follow. It never guesses. */
export function refuse(reason: string): never {
  const execution = executions.current();
  if (execution) execution.giveUp(reason);
  throw new Unsupported(reason);
}
