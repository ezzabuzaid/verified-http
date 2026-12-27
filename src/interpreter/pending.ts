import { ages } from './ages.ts';
import type { Moment } from './ages.ts';
import { Thrown } from './completion.ts';

/** How the body of an async function ended. */
export type Result = { readonly value: unknown } | Thrown;

/**
 * What a call of an async function gives: the promise of JavaScript, with a result that is there already.
 * The interpreter ran the whole body at the call. So it looks into the result only where the order of the work can make no difference: `Frame` and `AsyncFrame` say where.
 */
export class Pending {
  readonly madeAt: Moment = ages.next();
  readonly result: Result;
  /** Whether the call changed something that was there before it. Other code can see that. */
  readonly changedOlder: boolean;

  constructor(result: Result, changedOlder: boolean) {
    this.result = result;
    this.changedOlder = changedOlder;
  }

  /** The value, or the error of the app as a throw. */
  open(): unknown {
    if (this.result instanceof Thrown) throw this.result;
    return this.result.value;
  }
}

/** Whether a value is a promise of the app, or a list that has one as an element. */
export function holdsPending(value: unknown): boolean {
  return value instanceof Pending || (Array.isArray(value) && value.some((each) => each instanceof Pending));
}
