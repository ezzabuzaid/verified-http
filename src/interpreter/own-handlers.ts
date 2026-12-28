import { refuse } from '../check/execution.ts';
import { asSymbolic } from '../symbolic/symbolic.ts';
import { ages } from './ages.ts';
import type { Role } from './calls.ts';
import { Answer } from './context.ts';
import type { Context } from './context.ts';
import { callHandler, callInside } from './functions.ts';
import type { AppFunction } from './functions.ts';
import { isHttpException } from './http-exception.ts';
import type { Line } from './tree.ts';
import { kindOf, typeOf } from './values.ts';

/** The function of one call such as `app.onError(handler)`. */
export interface OwnHandler {
  readonly handler: AppFunction;
  /** Where the app sets it. */
  readonly line: Line;
}

/** The error that Hono makes of a value that the app threw. An error stays what it is. */
function errorOf(value: unknown, line: Line): Error {
  if (Error.isError(value)) return value;
  // A real unknown text is the message, and the message of an error is a known text here.
  if (asSymbolic(value) && typeOf(value) === 'string') return refuse(`the interpreter does not make an error of ${kindOf(value)} for the error handler${line.describe()}`);
  const error = new Error(typeof value === 'string' ? value : undefined, { cause: value });
  ages.made(error, line);
  return error;
}

/** Calls a function that answers the whole request. */
function answerOf({ handler, line }: OwnHandler, values: readonly unknown[], role: Role): Answer {
  const answer = callHandler(handler, values, role);
  return answer instanceof Answer ? answer : refuse(`the ${role} gives something else than an answer${line.describe()}`);
}

/** Who answers when no handler of a route does: the functions that the app set last, or the ones of the framework and of Hono. */
export class OwnHandlers {
  readonly #onError: OwnHandler | undefined;
  readonly #notFound: OwnHandler | undefined;

  /**
   * @param onError the function of `app.onError()`. Without one the error handler of `defineApp()` answers.
   * @param notFound the function of `app.notFound()`. Without one Hono answers.
   */
  constructor(onError: OwnHandler | undefined, notFound: OwnHandler | undefined) {
    this.#onError = onError;
    this.#notFound = notFound;
  }

  /** The answer to a value that the app threw. An error inside the error handler leaves it as `Thrown`. */
  answerError(value: unknown, context: Context): Answer {
    if (this.#onError) return answerOf(this.#onError, [errorOf(value, this.#onError.line), context], 'error handler');
    return new Answer(isHttpException(value) ? value.status : 500);
  }

  /** The answer to a request that no route takes. */
  answerNotFound(context: Context): Answer {
    return this.#notFound ? answerOf(this.#notFound, [context], 'notFound handler') : new Answer(404);
  }

  /** What `c.notFound()` gives: the promise of an async function. */
  notFoundInside(context: Context): unknown {
    return this.#notFound ? callInside(this.#notFound.handler, [context], 'notFound handler') : new Answer(404);
  }
}
