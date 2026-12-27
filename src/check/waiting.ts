/** The work did all that it can do by itself, and it still waits for something else. */
export class StillWaiting {}

/**
 * Runs work until it ends or can only wait, and until the promise jobs that it left behind are done.
 * No clock decides which of the two it is, as long as the work makes each promise that it waits for.
 * A promise from outside the work, such as one that the module of an app made, can be settled already or not yet. There the speed of the machine still decides (#11514).
 * The event loop calls two immediates that are queued together one after the other. Between them it runs only promise jobs and `process.nextTick`.
 * The tables of a check run and Hono need nothing more than those. So work that is not done at the second immediate waits for something outside.
 * One turn of the loop after a plain start is not the same: a timer that is due already runs in that turn, so a slow machine would decide the answer.
 */
export function runUntilItWaits<Result>(work: () => Promise<Result>): Promise<Result | StillWaiting> {
  const { promise, resolve, reject } = Promise.withResolvers<Result | StillWaiting>();
  let finish = () => resolve(new StillWaiting());
  setImmediate(() => {
    void work().then(
      (result) => (finish = () => resolve(result)),
      (error: unknown) => (finish = () => reject(error)),
    );
  });
  setImmediate(() => finish());
  return promise;
}
