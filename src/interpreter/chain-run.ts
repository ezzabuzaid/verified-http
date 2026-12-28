import type { Execution } from '../check/execution.ts';
import { refuse } from '../check/execution.ts';
import type { Chain } from './chain.ts';
import { Thrown } from './completion.ts';
import { Answer } from './context.ts';
import type { Context } from './context.ts';
import { NextFunction } from './framework.ts';
import { callHandler } from './functions.ts';
import { unreadableBody } from './http-exception.ts';
import type { OwnHandlers } from './own-handlers.ts';
import type { Entry, FunctionEntry } from './registrations.ts';

/** What the `input()` of a chain does with the body of the request. */
export type Body =
  | { readonly kind: 'accepted'; readonly value: unknown }
  /** The schema refuses it, so `input()` answers. */
  | { readonly kind: 'refused' }
  /** Hono throws in `input()`, before the schema sees the body. */
  | { readonly kind: 'unreadable'; readonly message: string };

/** Nobody has answered, and nobody will. Hono answers in four ways then, by the form of the chain, and one of them keeps the writes. */
function refuseSilence({ role, line }: FunctionEntry): never {
  return refuse(`${role === 'handler' ? 'the handler gives something else than the answer of c.json()' : 'a middleware neither gives an answer nor calls next()'}${line.describe()}`);
}

/**
 * One request on its way through a chain, as `compose` and `#dispatch` of Hono 5 do it.
 * An error is handled at the function that threw it, so the functions around that one see their `next()` end as if nothing happened. They see only an error that leaves the error handler.
 */
export class ChainRun {
  readonly #chain: Chain;
  readonly #body: Body | undefined;
  readonly #context: Context;
  readonly #handlers: OwnHandlers;
  readonly #execution: Execution;
  readonly #reached: Set<Entry>;
  #answer: Answer | undefined;

  /**
   * @param body what the `input()` of the chain gets, when the chain has one
   * @param reached gets each entry that the request reaches
   */
  constructor(chain: Chain, body: Body | undefined, context: Context, handlers: OwnHandlers, execution: Execution, reached: Set<Entry>) {
    this.#chain = chain;
    this.#body = body;
    this.#context = context;
    this.#handlers = handlers;
    this.#execution = execution;
    this.#reached = reached;
  }

  /** The answer of the request. Gives nothing when the error handler throws the last time that Hono asks it, and then the request fails. */
  answer(): Answer | undefined {
    const { entries, behind } = this.#chain;
    const [first] = entries;
    const isAlone = entries.length === 1;
    try {
      if (first && isAlone && behind === 'nothing') this.#runAlone(first);
      else this.#run(0);
      return this.#answer;
    } catch (error) {
      if (!(error instanceof Thrown)) throw error;
      // Hono calls the only function of a request without `compose`, so its error comes here for the first time.
      return this.#lastAnswer(error);
    }
  }

  /** The request as a whole asks the error handler once more. */
  #lastAnswer(thrown: Thrown): Answer | undefined {
    try {
      return this.#answerError(thrown);
    } catch (error) {
      if (!(error instanceof Thrown)) throw error;
      this.#execution.failed(error.value);
      return undefined;
    }
  }

  /** The run hears of the error first. Else an error handler that answers 500 for everything makes a request that is undone out of an error that nobody meant. */
  #answerError({ value }: Thrown): Answer {
    this.#execution.failed(value);
    return this.#handlers.answerError(value, this.#context);
  }

  /** The only function that a request meets. Here its own answer counts also when its `next()` got one from `notFound`, and `next()` gives nothing. */
  #runAlone(entry: Entry): void {
    const given = this.#call(entry, () => {
      this.#answer = this.#handlers.answerNotFound(this.#context);
    });
    if (given instanceof Answer) this.#answer = given;
    else if (entry.kind === 'function' && !(this.#answer && given === undefined)) refuseSilence(entry);
  }

  /** Runs the entry at this place, and in its `next()` the ones behind it. `notFound` stands at the end of each chain. */
  #run(index: number): void {
    const entry = this.#chain.entries[index];
    if (!entry) {
      this.#answer ??= this.#handlers.answerNotFound(this.#context);
      return;
    }
    let given: unknown;
    try {
      given = this.#call(entry, () => {
        this.#run(index + 1);
        return this.#context;
      });
    } catch (error) {
      if (!(error instanceof Thrown)) throw error;
      // The answer to an error takes the place of an answer that is there.
      this.#answer = this.#answerErrorAt(error);
      return;
    }
    // An answer that comes too late is dropped.
    if (given instanceof Answer) this.#answer ??= given;
    else if (!this.#answer && entry.kind === 'function') refuseSilence(entry);
  }

  #answerErrorAt(thrown: Thrown): Answer {
    try {
      return this.#answerError(thrown);
    } catch (error) {
      if (error instanceof Thrown && this.#chain.entries.length === 1 && this.#chain.behind === 'perhaps something') {
        refuse('Hono asks an error handler that throws once more when a request also meets another function, and only some requests of the route do');
      }
      throw error;
    }
  }

  #call(entry: Entry, goOn: () => unknown): unknown {
    if (entry.kind === 'input') return this.#readBody(goOn);
    this.#reached.add(entry);
    return callHandler(entry.called, [this.#context, new NextFunction(goOn)], entry.role);
  }

  #readBody(goOn: () => unknown): unknown {
    const body = this.#body;
    switch (body?.kind) {
      case undefined:
        throw new TypeError('a chain with an input() gets no body');
      case 'refused':
        return new Answer(400);
      case 'unreadable':
        throw new Thrown(unreadableBody(body.message));
      case 'accepted':
        this.#context.accept(body.value);
        return goOn();
    }
  }
}
