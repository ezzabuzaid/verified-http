import { getCallSites } from 'node:util';
import { describeError } from './ending.ts';
import { Refusal } from './refusal.ts';

/** What a piece of running code works for. It hears what goes wrong in that code. */
export interface Owner {
  /** The code met something that the checker cannot follow. */
  abandon(reason: string): void;
  /** An error reached a `catch` or a `finally` of the app. */
  caught(error: unknown): void;
}

/**
 * The real requests of the replay.
 * They run the same rewritten code, so they meet the same refusals and errors. The replay judges a request by its answer and by the database that it left, so nothing is recorded.
 */
export class Replay implements Owner {
  abandon(): void {}
  caught(): void {}
  unhandled(): void {}
}

/** The module of an app: its load, and the work that it started and that goes on afterwards, such as a worker or a timer. */
export class AppModule implements Owner {
  readonly #folder: string;
  #failure: string | undefined;

  constructor(url: string) {
    this.#folder = new URL('.', url).href;
  }

  abandon(reason: string): void {
    this.#failure ??= `code of the app that belongs to no route met something that the checker cannot follow, and any route can depend on it: ${reason}${this.place()}`;
  }

  /** Handling an error is normal code here. When this code works for a run, the run hears of the error, not the module. */
  caught(): void {}

  unhandled(error: unknown): void {
    // A refusal is recorded where it is made. It can belong to a run that this code worked for.
    if (error instanceof Refusal) return;
    this.#failure ??= `code of the app that belongs to no route failed, and nothing handled the failure (${describeError(error)})`;
  }

  /** The first reason why no route of this app can have a verdict. */
  get failure(): string | undefined {
    return this.#failure;
  }

  /** The line of the app that runs now, as the end of a reason. */
  place(): string {
    const site = getCallSites(200, { sourceMap: true }).find(({ scriptName }) => scriptName.startsWith(this.#folder) && !scriptName.includes('/node_modules/'));
    return site ? ` (${site.scriptName.slice(this.#folder.length)}:${site.lineNumber})` : '';
  }
}
