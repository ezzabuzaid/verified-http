/** The time that a replay shows to a handler. A replay sets it; the handler reads it. */
export class ManualClock {
  #now = 0;

  set(milliseconds: number): void {
    this.#now = milliseconds;
  }

  now(): number {
    return this.#now;
  }
}

export const replayClock = new ManualClock();

/** The number of loop steps that one replayed request may take. It stops a loop that never ends. */
export class StepBudget {
  #left = 0;

  refill(): void {
    this.#left = 100_000;
  }

  spend(): void {
    this.#left -= 1;
    if (this.#left < 0) throw new RangeError("a loop ran for more than 100,000 steps");
  }
}

export const replayBudget = new StepBudget();
