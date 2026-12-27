import type { ConcreteDatabase } from '../store/table.ts';
import { DeadlineExceeded } from './deadline.ts';
import type { Deadline } from './deadline.ts';
import { SerialQueue } from './serial-queue.ts';

/** Anything that answers a request with the tables it may use: a Hono app is one. */
export interface RequestTarget {
  request(path: string, init: RequestInit, env: object): Response | Promise<Response>;
}

/**
 * Runs each request in its own transaction, one request at a time.
 * This is what makes three assumptions of the checker true in a real run:
 * - a request that fails leaves no write behind;
 * - a request that takes too long is stopped and leaves no write behind;
 * - two requests never see each other's unfinished work.
 */
export class TransactionalHost {
  readonly #app: RequestTarget;
  readonly #database: ConcreteDatabase;
  readonly #deadline: Deadline;
  readonly #queue = new SerialQueue();

  constructor(app: RequestTarget, database: ConcreteDatabase, deadline: Deadline) {
    this.#app = app;
    this.#database = database;
    this.#deadline = deadline;
  }

  request(path: string, init: RequestInit): Promise<Response> {
    return this.#queue.run(async () => {
      const transaction = this.#database.begin();
      try {
        const response = await this.#deadline.race(Promise.resolve(this.#app.request(path, init, transaction.tables)));
        if (response.status >= 500) transaction.rollback();
        else transaction.commit();
        return response;
      } catch (error) {
        transaction.rollback();
        if (error instanceof DeadlineExceeded) return Response.json({ error: 'the request took too long and its writes were undone' }, { status: 503 });
        return Response.json({ error: 'the request failed and its writes were undone' }, { status: 500 });
      }
    });
  }
}
