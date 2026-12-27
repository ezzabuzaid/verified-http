function isObject(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

/**
 * Knows which errors are the intent of the app: the app made the error itself, and a `throw` of the app threw it.
 * The class of an error does not tell. `throw new TypeError()` is the app's own, and the TypeError of `undefined.x` is not.
 * A `throw` alone does not tell either, because `catch (error) { throw error }` also passes on an error that nobody meant.
 */
export class AppErrors {
  readonly #made = new WeakSet<Error>();
  readonly #thrown = new WeakSet<object>();
  /** Thrown texts, numbers and the like. A WeakSet cannot hold them. */
  readonly #thrownPlain = new Set<unknown>();

  /** The app made this value with `new` or with a call such as `Error('…')`. */
  made(value: unknown): void {
    if (value instanceof Error) this.#made.add(value);
  }

  /** A `throw` of the app throws this value. JavaScript itself throws only errors, so every other value is the app's own. */
  threw(value: unknown): void {
    if (value instanceof Error && !this.#made.has(value)) return;
    if (isObject(value)) this.#thrown.add(value);
    else this.#thrownPlain.add(value);
  }

  /** Whether the app meant this error. Hono puts a thrown value that is no error into the cause of a new error. */
  has(error: unknown): boolean {
    if (this.#wasThrown(error)) return true;
    return error instanceof Error && 'cause' in error && !(error.cause instanceof Error) && this.#wasThrown(error.cause);
  }

  #wasThrown(value: unknown): boolean {
    return isObject(value) ? this.#thrown.has(value) : this.#thrownPlain.has(value);
  }
}

export const appErrors = new AppErrors();
