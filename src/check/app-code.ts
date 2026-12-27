import { randomUUID } from 'node:crypto';

const textOf = Function.prototype.toString;

/**
 * Knows the functions and the classes of the app: those that the rewriter rewrote.
 * The rewriter writes a mark into the text of each of them, and JavaScript gives the text of a function.
 * So a function keeps its name, and a method, a private method and a function that is called before its line are known too.
 * No other code can have the mark, because each process makes a new one. The text of a native or a bound function is `[native code]`.
 */
export class AppCode {
  /** The words of a comment that the rewriter puts into each function and class. */
  readonly mark = `code of the app ${randomUUID()}`;
  readonly #known = new WeakMap<object, boolean>();

  has(value: unknown): value is Function {
    if (typeof value !== 'function') return false;
    const known = this.#known.get(value);
    if (known !== undefined) return known;
    const text: string = Reflect.apply(textOf, value, []);
    const isOfApp = text.includes(this.mark);
    this.#known.set(value, isOfApp);
    return isOfApp;
  }
}

export const appCode = new AppCode();
