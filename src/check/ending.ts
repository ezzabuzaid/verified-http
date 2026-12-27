import { inspect } from 'node:util';
import { HTTPException } from 'hono/http-exception';

/** The app or the store meant this ending. The real host ends the request in the same way, so a proof may use it. */
abstract class Meant {
  readonly status: number;

  constructor(status: number) {
    this.status = status;
  }

  /** The host undoes a request that is answered 5xx, so only the others change the data. */
  get committed(): boolean {
    return this.status < 500;
  }
}

/** The handler answered. */
export class Answered extends Meant {
  readonly how = 'answered';
}

/** A `throw` of the app ended the handler, and an error handler answered with this status. */
export class AppThrew extends Meant {
  readonly how = 'the app threw';
}

/** The store refused a write or a read, that ended the handler, and an error handler answered with this status. */
export class StoreRejected extends Meant {
  readonly how = 'the store rejected';
}

/** The checker cannot follow the handler. */
export class GaveUp {
  readonly how = 'the checker gave up';
  readonly reason: string;

  constructor(reason: string) {
    this.reason = reason;
  }
}

/** An error that nobody meant: a mistake of the app, of a library or of the checker itself. */
export class Unexplained {
  readonly how = 'an error that nobody meant';
  readonly error: string;
  /** What the error did. After a `catch` of the app the handler goes on, but not as a real request does. */
  readonly did: 'ended the handler' | 'reached a "catch" or a "finally" of the app';

  constructor(error: unknown, did: Unexplained['did']) {
    this.error = describeError(error);
    this.did = did;
  }

  get reason(): string {
    return `an error that no "throw" of the app made ${this.did}, and the checker cannot tell whether a real request would fail the same way (${this.error})`;
  }
}

/** An ending that says something about the app. */
export type MeantEnding = Answered | AppThrew | StoreRejected;

/** An ending that says nothing about the app, so the route is UNKNOWN. */
export type LostEnding = GaveUp | Unexplained;

/** How one run of a handler ended. */
export type Ending = MeantEnding | LostEnding;

export function isLost(ending: Ending): ending is LostEnding {
  return ending instanceof GaveUp || ending instanceof Unexplained;
}

/** The name and the message of an error, and also the status of an `HTTPException`, which can have no message. */
function textOf(error: unknown): string {
  if (error instanceof HTTPException) {
    const status = `HTTPException with the status ${error.status}`;
    return error.message ? `${status}: ${error.message}` : status;
  }
  return error instanceof Error ? `${error.name}: ${error.message}` : inspect(error, { depth: -1 });
}

/** An error on one line, for a reason. */
export function describeError(error: unknown): string {
  return textOf(error).replace(/\s+/g, ' ');
}
