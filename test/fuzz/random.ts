/** Random choices that a seed gives again. */
export class Random {
  #state: number;

  constructor(seed: number) {
    // Seeds that stand side by side start far from each other.
    this.#state = Math.imul(seed, 0x9e3779b1) >>> 0;
  }

  /** A number from 0 up to 1: the generator `mulberry32`. */
  next(): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let mixed = this.#state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  }

  /** Whether something happens that has this chance, from 0 to 1. */
  has(chance: number): boolean {
    return this.next() < chance;
  }

  /** A whole number from `least` to `most`. */
  whole(least: number, most: number): number {
    return least + Math.floor(this.next() * (most - least + 1));
  }

  pick<Item>(items: readonly Item[]): Item {
    const item = items[this.whole(0, items.length - 1)];
    if (item === undefined) throw new TypeError('there is nothing to pick from');
    return item;
  }

  /** Runs only the choice that it picks, so a choice may make a program of any size. */
  make(choices: readonly (() => string)[]): string {
    return this.pick(choices)();
  }

  /** From `least` to `most` pieces of code, one after the other. */
  repeat(least: number, most: number, piece: () => string, between = ' '): string {
    return Array.from({ length: this.whole(least, most) }, piece).join(between);
  }
}
