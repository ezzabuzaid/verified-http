import { appCode } from './app-code.ts';
import type { AppCode } from './app-code.ts';
import { BuiltInFunctions } from './built-in-functions.ts';
import { hiddenNameOf } from './built-in-names.ts';
import { DecidingFunction } from './callback-functions.ts';
import type { CallbackFunction, Reading } from './callback-functions.ts';
import type { Callee } from './callee.ts';
import { ComputingFunction } from './computing-functions.ts';
import { contentsOf, isPlainDate, listOutsideOf } from './contents.ts';
import type { Contents } from './contents.ts';
import { Models } from './models.ts';
import { MovingFunction } from './moving-functions.ts';
import type { Changed } from './moving-functions.ts';
import { ownObjects } from './own-objects.ts';
import type { OwnObjects } from './own-objects.ts';
import { promiseFunctions } from './promise-functions.ts';
import type { PromiseFunctions } from './promise-functions.ts';
import { requestGuard } from './request-guard.ts';
import { workingFunctions } from './working-functions.ts';
import type { WorkingFunctions } from './working-functions.ts';

/** The function is code of the app. The rewriter rewrote it, so the checker follows what it does. */
export class Entered {}

/** The function belongs to the checker, or the checker has a model for it. It takes symbolic values. */
export class Modelled {}

/** The function starts code of the app or lets it go on, such as `next()` or `resolve()`. It never looks at a value that it gets. That code can still run after the call. */
export class Working {}

/** A built-in function that JavaScript itself runs, because it reads plain values only. */
export class Listed {
  readonly changes: Changed | undefined;

  constructor(changes: Changed | undefined) {
    this.changes = changes;
  }
}

/** A built-in function that JavaScript itself runs, and that reads each result of a callback of the app. The run decides each of those results first. */
export class Deciding {
  readonly reads: Reading;
  readonly changes: Changed | undefined;

  constructor(reads: Reading, changes: Changed | undefined) {
    this.reads = reads;
    this.changes = changes;
  }
}

/** Nothing is known about what this call does. */
export class Unfollowed {
  /** The call as the user wrote it, and what about it cannot be followed. */
  readonly call: string;

  constructor(call: string) {
    this.call = call;
  }
}

/** The value is no function, so nothing is called: JavaScript throws a TypeError. */
export class NotCallable {}

export type Outcome = Entered | Modelled | Working | Listed | Deciding | Unfollowed | NotCallable;

const words: Readonly<Record<Exclude<Contents, 'plain'>, string>> = {
  'unknown value': 'with a value of the request or of a row',
  function: 'with a function',
  unreadable: 'with a value that the checker cannot look into',
};
const notOfApp = 'with a function that is not code of the app';

const entered = new Entered();
const modelled = new Modelled();
const working = new Working();
const notCallable = new NotCallable();

/**
 * Decides each call and each `new` of app code that runs on symbolic values.
 * Code that the rewriter did not rewrite sees a symbolic value as a plain object and answers something wrong without a word.
 * So only a function that is known runs, and every other call is refused.
 */
export class CallGuard {
  readonly #appCode: AppCode;
  readonly #models: Models;
  readonly #working: WorkingFunctions;
  readonly #promises: PromiseFunctions;
  readonly #own: OwnObjects;
  readonly #builtIns = new BuiltInFunctions();

  constructor(code: AppCode, models: Models, workingOnes: WorkingFunctions, promises: PromiseFunctions, own: OwnObjects) {
    this.#own = own;
    this.#appCode = code;
    this.#models = models;
    this.#working = workingOnes;
    this.#promises = promises;
  }

  /** @param text the call as the user wrote it, such as `amount.toFixed(…)` */
  call(text: string, callee: Callee, parameters: readonly unknown[]): Outcome {
    const { called, receiver } = callee;
    if (this.#appCode.has(called)) return entered;
    const isJson = this.#models.isJson(callee);
    if (isJson || this.#models.has(callee)) {
      if (parameters.some((each) => typeof each === 'function' && !this.#appCode.has(each))) return new Unfollowed(`${text} ${notOfApp}`);
      // Hono takes a symbolic status for an object with options, and answers 200.
      const answer = isJson ? contentsOf(parameters.slice(1)) : 'plain';
      return answer === 'plain' ? modelled : new Unfollowed(`${text} ${words[answer]} in its status or its headers`);
    }
    if (this.#working.has(called)) return working;
    if (this.#promises.has(called)) return this.#ofPromise(text, callee, parameters);
    const entry = this.#builtIns.called(called);
    if (entry instanceof ComputingFunction) {
      const readReceiver = this.#isHarmless(receiver, entry) ? undefined : receiver;
      return this.#computed(text, called, entry, [readReceiver, parameters]);
    }
    if (entry instanceof MovingFunction) {
      if (this.#movesIntoOlder(entry, receiver, parameters)) return this.#older(text, called);
      return this.#listed(text, called, entry.changes, entry.read(callee, parameters));
    }
    if (entry) return this.#overList(text, callee, entry, parameters);
    // A value of the checker does not have the methods of the value that it stands for.
    if (typeof called !== 'function') return contentsOf(receiver) === 'unknown value' ? new Unfollowed(`${text} ${words['unknown value']}`) : notCallable;
    return this.#unlisted(text, called);
  }

  /** `new X(…)`. */
  construct(text: string, called: unknown, parameters: readonly unknown[]): Outcome {
    if (called === Promise) return this.#canBeCalled(parameters[0]) ? working : new Unfollowed(`${text} ${notOfApp}`);
    return this.#constructed(text, called, parameters);
  }

  /** `super(…)`. The class of the app that is made is known, not the class whose code has the `super(…)`. So the first class above it that is not of the app must be able to take the values. */
  parent(text: string, made: Function, parameters: readonly unknown[]): Outcome {
    let above: unknown = made;
    while (this.#appCode.has(above)) above = Reflect.getPrototypeOf(above);
    return above === Function.prototype ? entered : this.#constructed(text, above, parameters);
  }

  #constructed(text: string, called: unknown, parameters: readonly unknown[]): Outcome {
    if (this.#appCode.has(called)) return entered;
    if (typeof called !== 'function') return notCallable;
    const computing = this.#builtIns.constructed(called);
    return computing ? this.#computed(text, called, computing, parameters) : this.#unlisted(text, called);
  }

  /** A function of a promise. It never looks at a value, so only the promise itself and the callbacks have to be known. */
  #ofPromise(text: string, callee: Callee, parameters: readonly unknown[]): Outcome {
    const refused = (why: string): Unfollowed => new Unfollowed(`${this.#named(text, callee.called)} ${why}`);
    if (!this.#promises.isPlain(callee, parameters)) return refused(words.unreadable);
    if (this.#promises.isRace(callee, parameters)) return refused('with more than one promise, where the fastest one wins');
    return this.#promises.callbacks(callee, parameters).every((each) => this.#canBeCalled(each)) ? working : refused(notOfApp);
  }

  /** A function of a list that calls a callback. The callback is code of the app, so only the list itself has to be known. */
  #overList(text: string, { called, receiver }: Callee, entry: CallbackFunction, [callback]: readonly unknown[]): Outcome {
    const deciding = entry instanceof DecidingFunction ? entry : undefined;
    const changes = deciding?.changesReceiver ? 'its receiver' : undefined;
    // Without a comparer, `sort` makes a text of each element and compares those.
    if (deciding?.reads === 'an order' && callback === undefined) return this.#listed(text, called, changes, contentsOf(receiver));
    const outside = listOutsideOf(receiver);
    if (outside !== 'plain') return this.#listed(text, called, changes, outside);
    if (!this.#canBeCalled(callback)) return new Unfollowed(`${this.#named(text, called)} ${notOfApp}`);
    if (changes && this.#isOlder(receiver, receiver)) return this.#older(text, called);
    // JavaScript throws its TypeError for a callback that is no function.
    return deciding && typeof callback === 'function' ? new Deciding(deciding.reads, changes) : new Listed(changes);
  }

  #movesIntoOlder({ changes }: MovingFunction, receiver: unknown, parameters: readonly unknown[]): boolean {
    switch (changes) {
      case 'its receiver':
        return this.#isOlder(receiver, [receiver, parameters]);
      case 'its first argument':
        // `Object.assign` moves only the values after its target. Its receiver `Object` is a function, and says nothing about them.
        return this.#isOlder(parameters[0], parameters.slice(1));
      case undefined:
        return false;
    }
  }

  /**
   * Whether a call would put an unknown value into something that is older than the run, or move one there. Such a list keeps what each request left, and a later request reads it.
   * @param target what the call changes
   * @param values everything that the call gets
   */
  #isOlder(target: unknown, values: unknown): boolean {
    return !this.#own.has(target) && contentsOf(values) !== 'plain';
  }

  #older(text: string, called: unknown): Unfollowed {
    return new Unfollowed(`${this.#named(text, called)} with a value that is not plain, on something that this run did not make`);
  }

  /** Whether JavaScript may call this value for the app: the checker follows the function. A value that is no function is never called. */
  #canBeCalled(value: unknown): boolean {
    return typeof value !== 'function' || this.#appCode.has(value) || this.#working.has(value);
  }

  #computed(text: string, called: unknown, { changesReceiver }: ComputingFunction, values: readonly unknown[]): Outcome {
    return this.#listed(text, called, changesReceiver ? 'its receiver' : undefined, contentsOf(values));
  }

  /** @param read what stands in the part of the call that the function reads */
  #listed(text: string, called: unknown, changes: Changed | undefined, read: Contents): Outcome {
    return read === 'plain' ? new Listed(changes) : new Unfollowed(`${this.#named(text, called)} ${words[read]}`);
  }

  #unlisted(text: string, called: unknown): Unfollowed {
    return new Unfollowed(this.#named(text, called).replace(/,$/, ''));
  }

  #named(text: string, called: unknown): string {
    const name = hiddenNameOf(called, text);
    return name === undefined ? text : `${text}, which is ${name},`;
  }

  /** `Math` holds functions, but as the receiver of `Math.max` it says nothing about the values of the app. A plain date is the receiver of its own methods. */
  #isHarmless(receiver: unknown, { home }: ComputingFunction): boolean {
    return receiver === home || (home === Date.prototype && isPlainDate(receiver));
  }
}

export const callGuard = new CallGuard(appCode, new Models(requestGuard), workingFunctions, promiseFunctions, ownObjects);
