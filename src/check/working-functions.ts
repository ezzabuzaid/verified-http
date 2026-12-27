/**
 * Knows the functions that Hono, JavaScript or the checker makes and hands to the app, and that only start code of the app or let it go on:
 * the `next` of a middleware, `fetch` of an app that the checker watches, what `input()` gives, and the `resolve` and `reject` of a promise.
 * None of them looks at a value that it gets. Each is known from the moment when it is handed out, and not by a name, so a function of the app that is called `next` is not one of them.
 */
export class WorkingFunctions {
  readonly #handedOut = new WeakSet<object>();

  /** The app gets this function from now on. */
  handOut(work: unknown): void {
    if (typeof work === 'function') this.#handedOut.add(work);
  }

  has(value: unknown): boolean {
    return typeof value === 'function' && this.#handedOut.has(value);
  }
}

export const workingFunctions = new WorkingFunctions();
