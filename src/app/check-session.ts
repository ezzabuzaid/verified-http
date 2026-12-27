import type * as z from 'zod';
import type { Execution } from '../check/execution.ts';
import type { SymbolicRequest } from '../check/symbolic-request.ts';

/** What the checker hands to the app with each request of a check run. */
export class CheckSession {
  readonly #execution: Execution;
  readonly #request: SymbolicRequest;

  constructor(execution: Execution, request: SymbolicRequest) {
    this.#execution = execution;
    this.#request = request;
  }

  input(schema: z.ZodType): unknown {
    this.#execution.open('the body of the request');
    return this.#request.read(schema);
  }

  failed(error: unknown): void {
    this.#execution.failed(error);
  }
}

/** The check session of a request, when the request is part of a check run. */
export function checkSessionOf(env: unknown): CheckSession | undefined {
  return typeof env === 'object' && env !== null && 'check' in env && env.check instanceof CheckSession ? env.check : undefined;
}
