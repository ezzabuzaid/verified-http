import { replayBudget } from '../check/manual-clock.ts';
import type { ManualClock } from '../check/manual-clock.ts';
import { Deadline } from '../host/deadline.ts';
import { TransactionalHost } from '../host/transactional-host.ts';
import type { RequestTarget } from '../host/transactional-host.ts';
import type { ConcreteDatabase } from '../store/table.ts';
import type { Transition } from './state-explorer.ts';

/**
 * Checks that a second database behaves as the first one did.
 * It repeats each recorded step on the second database and compares the answer and the content.
 */
export class AgreementCheck {
  readonly #host: TransactionalHost;
  readonly #database: ConcreteDatabase;
  readonly #clock: ManualClock;

  constructor(app: RequestTarget, database: ConcreteDatabase, clock: ManualClock) {
    this.#host = new TransactionalHost(app, database, new Deadline(50));
    this.#database = database;
    this.#clock = clock;
  }

  /** The steps on which the second database gave another answer or another content. */
  async disagreements(transitions: readonly Transition[]): Promise<string[]> {
    const disagreements: string[] = [];
    for (const transition of transitions) {
      this.#database.restore(transition.before);
      this.#clock.set(transition.clock);
      replayBudget.refill();
      const init = { method: transition.action.route.method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(transition.action.body) };
      const response = await this.#host.request(transition.action.route.path, init);
      const after = this.#database.snapshot();
      if (response.status !== transition.status || after !== transition.after) {
        disagreements.push(`${transition.action.label} on ${transition.before}: ${this.#database.name} answered ${response.status} and holds ${after}; expected ${transition.status} and ${transition.after}`);
      }
    }
    return disagreements;
  }
}
