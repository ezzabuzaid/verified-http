/** What a call calls: the value that should be a function, its receiver, and the key when the function was read from the receiver by one. Each was read once, in the order of JavaScript. */
export class Callee {
  readonly called: unknown;
  readonly receiver: unknown;
  readonly key: unknown;

  constructor(called: unknown, receiver: unknown, key: unknown) {
    this.called = called;
    this.receiver = receiver;
    this.key = key;
  }
}
