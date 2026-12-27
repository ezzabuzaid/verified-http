import { AsyncLocalStorage } from 'node:async_hooks';
import type { BoolTerm, IntTerm, Smt } from '../smt/smt.ts';
import { StoreRejection } from '../store/table.ts';
import { appErrors } from './app-errors.ts';
import { Answered, AppThrew, describeError, GaveUp, StoreRejected, Unexplained } from './ending.ts';
import type { Ending, LostEnding, MeantEnding } from './ending.ts';
import { handlerCalls } from './handler-calls.ts';
import { AppModule, Replay } from './owner.ts';
import type { Owner } from './owner.ts';
import { Refusal } from './refusal.ts';
import { rowTurns } from './row-turns.ts';
import { StillWaiting } from './waiting.ts';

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

/** The code of the app that the checker follows on symbolic values. The check runs each of them once for all rows, except a handler. */
export type FollowedCode = 'a handler' | 'a loop over rows' | 'a filter' | 'an invariant';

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

  /** A question about every row of a loop at once. The path of the handler takes a side, although the loop answers the questions about one row. */
  decideForEveryRow(condition: BoolTerm): boolean {
    const rowDecider = this.#rowDecider;
    this.#rowDecider = undefined;
    try {
      return this.decide(condition);
    } finally {
      this.#rowDecider = rowDecider;
    }
  }

  /**
   * A loop over rows wrote some rows and not the others, so from here on the state of the tables is not known.
   * Only a request that the host undoes can be followed to its end, because nothing of that state stays.
   */
  losesTables(reason: string): void {
    this.#execution.mustBeUndone(reason);
  }

  /** A fact about the world of this run, such as "a new id is not in use". */
  assume(fact: BoolTerm): void {
    this.path.push(fact);
  }

  oblige(description: string, holds: BoolTerm): void {
    this.obligations.push(new Obligation(description, holds, [...this.path, ...this.#rowsExist, ...(this.#rowDecider?.conditions() ?? [])]));
  }

  /** Runs a filter on a row that is known to exist. A filter may not ask a yes-or-no question, and it may not fail: on an empty table JavaScript never runs it, so there the request goes on. */
  plainly<Result>(rowExists: BoolTerm, work: () => Result): Result {
    const outer = this.#stage;
    this.#stage = { name: 'filter', rowsExist: [...this.#rowsExist, rowExists] };
    try {
      return work();
    } catch (error) {
      if (error instanceof Refusal) throw error;
      return this.#execution.giveUp(`a filter must only compute, because the check runs it once for all rows, but it ends with an error (${describeError(error)})${executions.place()}`);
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
      if (error instanceof Refusal) throw error;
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

/**
 * One evaluation of one invariant. Code that it started and that goes on after it is not part of it.
 * It keeps the first reason why its result says nothing, so a `catch` in the invariant cannot hide that.
 */
class InvariantEvaluation implements Owner {
  readonly condition = new OpenInvariant();
  #isOpen = true;
  #reason: string | undefined;

  abandon(reason: string): void {
    this.#reason ??= reason;
  }

  /** No invariant needs to handle an error, so none is asked whether somebody meant it. */
  caught(error: unknown): void {
    this.abandon(`an error reached a "catch" or a "finally" of the invariant (${describeError(error)})`);
  }

  close(): void {
    this.#isOpen = false;
  }

  get isOpen(): boolean {
    return this.#isOpen;
  }

  get reasonGivenUp(): string | undefined {
    return this.#reason;
  }
}

/**
 * One run of one handler along one path, on symbolic values.
 * The run is open until the handler answers. A real host keeps the writes at that moment and refuses each later use of the store, so a closed run refuses it too.
 */
export class Execution implements Owner {
  readonly clock: IntTerm;
  readonly smt: Smt;
  readonly #decisions: Decisions;
  readonly #run: OpenRun;
  /** The one way to the run. An answer replaces it with a way that refuses. */
  #way: (use: string) => OpenRun = () => this.#run;
  /** The first reason why this run says nothing about the app. Nothing removes it. */
  #lost: LostEnding | undefined;
  /** Why the state of the tables is not known any more. */
  #unknownTables: string | undefined;
  /** What an answer means. An error that ends the handler changes it. */
  #meant: (status: number) => MeantEnding = (status) => new Answered(status);
  #isJudged = false;
  /** Whether a handler of this run gave its answer. */
  #hasAnswered = false;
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
    // Code of the module, such as a worker, works for no one handler. So it may use the run only as long as no handler answered.
    if (handlerCalls.current()?.hasAnswered ?? this.#hasAnswered) this.#refuseLateWork(use);
    // The check ran the body once, so what the body left behind is there once too, and not once for each row.
    if (rowTurns.current()?.isOver) this.giveUp(`a loop over rows did not wait for work that it started, and that work went on after its turn: it used ${use}`);
    return this.#way(use);
  }

  /**
   * A handler gave its answer, and Hono goes on with it: it can still be in the middle of a middleware that waits for `next()`.
   * What that handler left behind is late work already. A real host keeps or loses its writes by the number of promise jobs that come before the answer is sent, so no verdict may depend on it.
   */
  answered(): void {
    this.#hasAnswered = true;
  }

  /** The app answered, or it can only wait. What it does from now on is not part of the request. */
  close(): void {
    // A loop writes at its end, for all rows at once. A real loop has changed some of the rows by now.
    if (this.#run.inRowLoop) this.abandon('the handler answered before its loop over the rows of a table ended');
    this.#way = (use) => this.#refuseLateWork(use);
  }

  #refuseLateWork(use: string): never {
    return this.giveUp(`the handler went on working after it answered: it used ${use}`);
  }

  giveUp(reason: string): never {
    this.abandon(reason);
    throw new Refusal(reason);
  }

  /** From now on the run says something only when the host undoes the request. The handler may still answer, but it may not use the run again. */
  mustBeUndone(reason: string): void {
    this.#unknownTables = reason;
    this.#way = () => this.giveUp(reason);
  }

  /** Records that the run cannot be followed. It does not stop the code. */
  abandon(reason: string): void {
    this.#lost ??= new GaveUp(reason);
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

  /**
   * An error ended the handler. Only two errors say that a real request fails too: one that a `throw` of the app made, and one that the store declares.
   * A refusal can come from other code than this run, such as a promise that an earlier run made.
   */
  failed(error: unknown): void {
    if (error instanceof Refusal) this.abandon(error.message);
    else if (error instanceof StoreRejection) this.#meant = (status) => new StoreRejected(status);
    else if (appErrors.has(error)) this.#meant = (status) => new AppThrew(status);
    else this.#unexplained(new Unexplained(error, 'ended the handler'));
  }

  /**
   * An error that nobody meant holds back a proof only when a request can take the path of this run.
   * The path says nothing about one row of a loop: the row can also come up in a run that ends at another row, where the check does not come to it. So there the error counts always.
   */
  #unexplained(ending: Unexplained): void {
    if (this.#run.inRowLoop || this.#unknownTables !== undefined) this.abandon(ending.reason);
    else this.#lost ??= ending;
  }

  /**
   * An error reached a `catch` or a `finally` of the app, which can drop it and answer as if the request failed.
   * Handling the error of a `throw` of the app or of the store is normal code. Any other error is judged here, because nothing can judge it later.
   */
  caught(error: unknown): void {
    if (error instanceof Refusal) this.abandon(error.message);
    else if (!(error instanceof StoreRejection) && !appErrors.has(error)) this.#unexplained(new Unexplained(error, 'reached a "catch" or a "finally" of the app'));
  }

  /** Work of this run failed, and nothing handled that. A run that has its ending keeps it: its answer was there before the failure, and the host keeps that answer. */
  unhandled(error: unknown): void {
    this.abandon(error instanceof Refusal ? error.message : `work that the handler did not wait for failed, and nothing handled the failure (${describeError(error)})`);
  }

  /** Says how the run ended. It is asked once, so late work that a timer starts cannot change a verdict. */
  judge(answer: Response | StillWaiting): Ending {
    this.#isJudged = true;
    if (answer instanceof StillWaiting) {
      const ending = (this.#lost ??= new GaveUp('the handler waits for something outside the store: a timer, a network call or a promise that nothing resolves'));
      this.close();
      return ending;
    }
    // Hono 5 gives its own context object when a handler behind a validator returns nothing. That object has no status.
    if (!(answer instanceof Response)) return (this.#lost ??= new GaveUp('the handler gave no response'));
    const meant = this.#meant(answer.status);
    if (this.#unknownTables !== undefined && meant.committed) this.abandon(this.#unknownTables);
    return this.#lost ?? meant;
  }

  get isJudged(): boolean {
    return this.#isJudged;
  }

  get reasonGivenUp(): string | undefined {
    return this.#lost?.reason;
  }

  /** The code that runs now. */
  get code(): FollowedCode {
    if (this.#run.isOneCondition) return 'a filter';
    // Work that a body left behind still belongs to its loop when that loop is over.
    return this.#run.inRowLoop || rowTurns.current() ? 'a loop over rows' : 'a handler';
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

/**
 * Finds what the current code belongs to, across every `await`: a run, the evaluation of an invariant, the replay, or the module of the app.
 * Nothing is there for code of the process around the check. Node.js also loses it in one place, the callback of a `FinalizationRegistry`.
 */
export class Executions {
  readonly #storage = new AsyncLocalStorage<Execution | InvariantEvaluation | Replay | AppModule>();
  /** A module loads once in a process, so a later check of the same app must still know what went wrong in that load. */
  readonly #apps = new Map<string, AppModule>();
  /** The app that is checked now. */
  #app: AppModule | undefined;
  /** The last run, or the replay while it goes on. */
  #latest: Execution | Replay | undefined;

  /** The app whose file is at this URL. From now on it is the one that is checked. */
  app(url: string): AppModule {
    const app = this.#apps.get(url) ?? new AppModule(url);
    this.#apps.set(url, app);
    this.#app = app;
    this.#latest = undefined;
    return app;
  }

  /** Loads the module of an app. */
  load<Result>(app: AppModule, work: () => Promise<Result>): Promise<Result> {
    return this.#storage.run(app, work);
  }

  /** Sends real requests. The replay goes on until the promise jobs that they left behind are done, also those of a worker. No timer runs in between. */
  async replay<Result>(work: () => Promise<Result>): Promise<Result> {
    const replay = new Replay();
    this.#latest = replay;
    try {
      return await this.#storage.run(replay, work);
    } finally {
      await new Promise<void>((resolve) => process.nextTick(resolve));
      this.#latest = undefined;
    }
  }

  run<Result>(execution: Execution, work: () => Result): Result {
    this.#latest = execution;
    return rowTurns.keep(() => this.#storage.run(execution, work));
  }

  /** Evaluates an invariant, on symbolic values in the proof and on real ones in the replay. It throws a `Refusal` when the result says nothing, also when the invariant caught the refusal or failed with another error. */
  evaluate<Result>(invariant: () => Result): Result {
    const evaluation = new InvariantEvaluation();
    const result = this.#storage.run(evaluation, () => {
      try {
        return { value: invariant() };
      } catch (error) {
        evaluation.abandon(`the invariant ended with an error (${describeError(error)})`);
        return undefined;
      } finally {
        evaluation.close();
      }
    });
    if (evaluation.reasonGivenUp !== undefined || !result) throw new Refusal(evaluation.reasonGivenUp);
    return result.value;
  }

  /** The run that the current code belongs to. Code of an invariant, of the replay and of the module belongs to no run. */
  current(): Execution | undefined {
    const current = this.#storage.getStore();
    return current instanceof Execution ? current : undefined;
  }

  /** Whether the current code works for a run, also when it is code of the module, such as a worker. */
  get isInRun(): boolean {
    return this.#storage.getStore() !== undefined && this.#owner() instanceof Execution;
  }

  /** The run that the current code works for. Code of the module, such as a worker, works for the run that goes on now. */
  served(): Execution | undefined {
    const owner = this.#owner();
    return owner instanceof Execution ? owner : undefined;
  }

  /** An error handler of a Hono app takes this error, so it ended a handler, whatever the error handler answers. */
  failed(error: unknown): void {
    const owner = this.#owner();
    if (owner instanceof Execution) owner.failed(error);
    else owner?.caught(error);
  }

  /** The start of each `catch` and `finally` of the app: the error that arrived there is judged before the app can drop it. */
  caught(error: unknown): void {
    this.#owner()?.caught(error);
  }

  /** A promise failed, and nothing handled that. Gives false when nothing says that the app made the promise. */
  unhandled(error: unknown): boolean {
    const current = this.#storage.getStore();
    // The invariant gave its result already, so only the app itself can hear of work that it left behind.
    const owner = current instanceof InvariantEvaluation ? this.#app : current;
    owner?.unhandled(error);
    return owner !== undefined;
  }

  /**
   * Who hears what goes wrong in the current code.
   * Code of the module, such as a worker, can work for the run or the replay that goes on now. Those take promise jobs only, so a timer of the module never runs during a run.
   */
  #owner(): Owner | undefined {
    const current = this.#storage.getStore();
    if (current instanceof Execution || current instanceof Replay || (current instanceof InvariantEvaluation && current.isOpen)) return current;
    const ongoing = this.#latest instanceof Execution && this.#latest.isJudged ? undefined : this.#latest;
    return ongoing ?? (current instanceof AppModule ? current : this.#app);
  }

  /**
   * The run or the invariant that the current code belongs to. It refuses code that belongs to neither.
   * @param use what the code uses, such as `a condition`. The reason names it.
   */
  open(use: string): OpenRun | OpenInvariant {
    const current = this.#storage.getStore();
    if (current instanceof Execution) return current.open(use);
    if (current instanceof InvariantEvaluation && current.isOpen) return current.condition;
    return this.refuse(`code that belongs to no run of a handler used ${use}`);
  }

  /**
   * The current code uses a value of a request or of a row. The code of an open run may do that, and so may an invariant and a worker that serves an open run.
   * The module can also keep such a value and use it when no run goes on. The checker does not follow that, and the solver can be busy at that moment.
   */
  useValue(): void {
    const use = 'a value of the request or of a row';
    const owner = this.#owner();
    if (owner instanceof Execution) this.current()?.open(use);
    else if (owner instanceof AppModule) this.refuse(`code that belongs to no run of a handler used ${use}`);
  }

  /**
   * The current code is about to write. JavaScript runs a filter and a condition of an invariant once for each row, and never on an empty table.
   * The check runs them once, so what they write says nothing about a real request, and they may only compute. A loop over rows may write to what its body made: `changeOutsideTurn`.
   * @param write what the code does, such as `changes the variable "seen"`. The reason names it.
   */
  write(write: string): void {
    const owner = this.#owner();
    if (owner instanceof InvariantEvaluation) this.#refuseWrite('an invariant', write);
    if (owner instanceof Execution && owner.code === 'a filter') this.#refuseWrite(owner.code, write);
  }

  /**
   * The current code calls a function that changes its receiver, such as `push`. A loop over rows may not do it either: the rewriter sees only the writes that the body itself has.
   * @param code the code that calls
   * @param call what it does, such as `calls seen.push(…)`
   */
  change(code: FollowedCode, call: string): void {
    if (code !== 'a handler') this.#refuseWrite(code, call);
  }

  /**
   * The body of a loop over rows is about to change something that its turn did not make. Each row would change it again, and the check runs the body once.
   * @param write what the code does, such as `changes the variable "count"`
   */
  changeOutsideTurn(write: string): never {
    return this.refuse(`a loop over rows may change only its row and what the body itself made, because the check runs the body once for all rows, but it ${write}${this.place()}. Use sum() or count() for a total`);
  }

  #refuseWrite(code: FollowedCode, write: string): never {
    return this.refuse(`${code} must only compute, because the check runs it once for all rows, but it ${write}${this.place()}`);
  }

  /** The line of the app that runs now, as the end of a reason. */
  place(): string {
    return this.#app?.place() ?? '';
  }

  /**
   * Which code runs now on symbolic values, also when it is code of the module that works for a run, such as a worker.
   * Gives nothing while the module loads and in the replay. There every value is real, also for an invariant, so nothing has to be followed.
   */
  followed(): FollowedCode | undefined {
    const owner = this.#owner();
    if (owner instanceof Execution) return owner.code;
    return owner instanceof InvariantEvaluation && !(this.#latest instanceof Replay) ? 'an invariant' : undefined;
  }

  /** Stops at code that the checker cannot follow. It never guesses. */
  refuse(reason: string): never {
    this.#owner()?.abandon(reason);
    throw new Refusal(reason);
  }
}

export const executions = new Executions();

export function refuse(reason: string): never {
  return executions.refuse(reason);
}
