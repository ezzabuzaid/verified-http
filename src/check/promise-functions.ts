import { types } from 'node:util';
import { appErrors } from './app-errors.ts';
import type { AppErrors } from './app-errors.ts';
import type { Callee } from './callee.ts';
import { isList } from './contents.ts';
import { executions } from './execution.ts';
import type { Executions } from './execution.ts';
import { workingFunctions } from './working-functions.ts';
import type { WorkingFunctions } from './working-functions.ts';

const { then: thenOf, catch: catchOf, finally: finallyOf } = Promise.prototype;
const { all, allSettled, race, reject: rejected, resolve: resolved, withResolvers } = Promise;

/** They take the promises of a list. */
const ofLists = new Set<unknown>([all, allSettled, race]);
const ofPromise = new Set<unknown>([...ofLists, rejected, resolved, withResolvers]);
const ofPrototype = new Set<unknown>([thenOf, catchOf, finallyOf]);

/**
 * The functions of a promise. A promise carries a value and never looks at it, so the value may be unknown. JavaScript itself runs each of them.
 * Two things need the checker:
 * - an error that a promise takes, as `.catch(() => …)` does, is judged first, as an error in a `catch` clause of the app is. Else the app could drop an error that no real request has;
 * - `resolve` and `reject` are new functions for each promise, so the checker remembers them.
 */
export class PromiseFunctions {
  readonly #executions: Executions;
  readonly #errors: AppErrors;
  readonly #working: WorkingFunctions;
  readonly #rejects = new WeakSet<object>([rejected]);

  constructor(runs: Executions, errors: AppErrors, working: WorkingFunctions) {
    this.#executions = runs;
    this.#errors = errors;
    this.#working = working;
  }

  /** Whether a function is one of a promise. `resolve` and `reject` of a promise are known as working functions. */
  has(called: unknown): boolean {
    return ofPromise.has(called) || ofPrototype.has(called);
  }

  /** Whether the call works on a promise, or a list of them, of JavaScript itself. A class of the app that extends `Promise` runs its own code between the steps of JavaScript. */
  isPlain({ called, receiver }: Callee, parameters: readonly unknown[]): boolean {
    if (ofPrototype.has(called)) return types.isPromise(receiver) && Reflect.getPrototypeOf(receiver) === Promise.prototype;
    return receiver === Promise && (!ofLists.has(called) || isList(parameters[0]));
  }

  /** Whether the speed of the work decides the result: `race` gives the first of many. The check knows only one order, and a store that is slower for one of them has another. */
  isRace({ called }: Callee, [list]: readonly unknown[]): boolean {
    return called === race && isList(list) && list.length > 1;
  }

  /** The arguments that JavaScript will call. The arguments of the other functions are values, also when they are functions. */
  callbacks({ called }: Callee, [first, second]: readonly unknown[]): readonly unknown[] {
    if (called === thenOf) return [first, second];
    return ofPrototype.has(called) ? [first] : [];
  }

  /** Runs a call of the app, whatever function it calls. It must see every call, also while the module loads: a `resolve` from there can end the wait of a handler. */
  call(called: Function, receiver: unknown, parameters: readonly unknown[]): unknown {
    this.#judge(called, receiver, parameters);
    // The app rejects the promise with this error, as a `throw` does. An error that it only passes on stays what it was.
    if (this.#rejects.has(called)) this.#errors.threw(parameters[0]);
    const value: unknown = Reflect.apply(called, receiver, parameters);
    if (called === withResolvers) this.#remember(value);
    return value;
  }

  /** Runs `new Promise(executor)` of the app. */
  construct([executor, ...rest]: readonly unknown[]): unknown {
    // JavaScript throws its TypeError.
    if (typeof executor !== 'function') return Reflect.construct(Promise, [executor, ...rest]);
    return new Promise((resolve, reject) => {
      this.#remember({ resolve, reject });
      try {
        Reflect.apply(executor, undefined, [resolve, reject]);
      } catch (error) {
        // JavaScript drops this error when the promise has its result already.
        this.#executions.caught(error);
        throw error;
      }
    });
  }

  #remember(made: unknown): void {
    if (typeof made !== 'object' || made === null || !('resolve' in made) || !('reject' in made)) return;
    this.#working.handOut(made.resolve);
    this.#working.handOut(made.reject);
    if (typeof made.reject === 'function') this.#rejects.add(made.reject);
  }

  /**
   * Judges the failure of each promise that a call takes.
   * `all` and `race` take every failure and pass on only the first one, so each of them is judged.
   * `then` without a second function takes no failure: it goes on in the promise that `then` gives.
   */
  #judge(called: unknown, receiver: unknown, parameters: readonly unknown[]): void {
    const [first, second] = parameters;
    if (ofLists.has(called) && isList(first)) for (const each of first) this.#judgeFailure(each);
    const onFailure = called === thenOf ? second : first;
    if (ofPrototype.has(called) && typeof onFailure === 'function') this.#judgeFailure(receiver);
  }

  /** This step stands before the step of the app, so the error is judged before the app can drop it. */
  #judgeFailure(promise: unknown): void {
    if (types.isPromise(promise)) void Reflect.apply(thenOf, promise, [undefined, (error: unknown) => this.#executions.caught(error)]);
  }
}

export const promiseFunctions = new PromiseFunctions(executions, appErrors, workingFunctions);
