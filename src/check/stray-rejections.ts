import { describeError } from './ending.ts';
import { executions } from './execution.ts';
import type { AppModule } from './owner.ts';

/** Something went wrong outside every run of a handler. It says nothing about any one route, so there is no verdict. */
export class AppFailed extends Error {}

/**
 * Takes each rejection that nothing handles. Without this, Node.js ends the process with a stack trace, and no route gets a verdict.
 * Node.js reports such a rejection in the async context of the work that failed, so the owner of that work is known.
 */
export class StrayRejections implements Disposable {
  readonly #app: AppModule;
  /** The first rejection without an owner. */
  #failure: string | undefined;

  constructor(app: AppModule) {
    this.#app = app;
    process.on('unhandledRejection', this.#take);
  }

  readonly #take = (error: unknown): void => {
    if (executions.unhandled(error)) return;
    this.#failure ??= `a promise failed during the check, and nothing handled the failure (${describeError(error)}). It is of the process around the check, or of a cleanup callback of the app: Node.js does not say which`;
  };

  /** Ends the check when something went wrong that belongs to no run. */
  refuseFailure(): void {
    const failure = this.#app.failure ?? this.#failure;
    if (failure !== undefined) throw new AppFailed(failure);
  }

  [Symbol.dispose](): void {
    process.off('unhandledRejection', this.#take);
  }
}
