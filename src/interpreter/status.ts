import { refuse } from '../check/execution.ts';
import type { Line } from './tree.ts';
import { kindOf } from './values.ts';

/** A response with one of these has no body, and Hono throws when it gives one a body. */
const WITHOUT_BODY: ReadonlySet<number> = new Set([204, 205, 304]);

/**
 * The status of an answer that has a body. The host keeps the writes of a request below 500 and undoes them from there on, so a status that is not known is refused.
 * @param maker what the app calls, as a reason names it
 */
export function statusOf(value: unknown, maker: string, line: Line): number {
  // Outside this range a real response cannot be made either.
  const isStatus = typeof value === 'number' && Number.isInteger(value) && value >= 200 && value <= 599 && !WITHOUT_BODY.has(value);
  return isStatus ? value : refuse(`the interpreter follows ${maker} only with a known status from 200 to 599 that has a body, and it gets ${kindOf(value)}${line.describe()}`);
}
