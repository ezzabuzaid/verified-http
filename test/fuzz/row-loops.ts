import type { Random } from './random.ts';

const CONDITIONS = ['task.done > 3', 'task.done <= 3', 'task.total > 5', 'task.done === 0', 'task.done > 0 && task.total < 6', 'task.done > 6 || task.done < 2'];

/** What the body writes to its row. The column refuses 5,000, and it refuses the two sums for some rows. */
const VALUES = ['{ total: 0 }', '{ done: 0 }', '{ total: 0, done: 1 }', '{ done: 5_000 }', '{ done: 5_000 }', '{ done: 5_000 }', '{ done: task.done + 995 }', '{ total: task.total + 995 }'];

const ENDS = ["throw new Error('hard');", "throw new Error('hard');", "throw new Error('soft');", 'return c.json({}, 200);', 'return c.json({}, 500);', 'continue;', ''];

const GUARDS = ['', '', 'if (!(await tasks.some((task) => task.done > 3))) return c.json({}, 200);'];

/** Makes the handler of a route that loops over the rows of a table: its writes, its conditions, each `try` and each early end stand anywhere in the body. */
export class RowLoops {
  readonly #random: Random;

  constructor(random: Random) {
    this.#random = random;
  }

  handler(): string {
    const random = this.#random;
    // A body of three levels can have so many paths that its check takes half a minute.
    const depth = random.pick([1, 2, 2, 2, 2, 3]);
    return `async (c) => { const { tasks } = c.env; ${random.pick(GUARDS)} for (const task of await tasks.where(() => true)) { ${this.#block(depth)} } return c.json({}, 200); }`;
  }

  #block(depth: number): string {
    return this.#random.repeat(1, this.#random.pick([1, 1, 2]), () => this.#statement(depth));
  }

  #statement(depth: number): string {
    const random = this.#random;
    const update = (): string => `await tasks.update(task.id, ${random.pick(VALUES)});`;
    const end = (): string => random.pick(ENDS);
    if (depth === 0) return random.make([update, update, end]);
    const block = (): string => this.#block(depth - 1);
    const choice = (): string => `if (${random.pick(CONDITIONS)}) { ${block()} } else { ${block()} }`;
    const caught = (): string => `try { ${block()} } catch (error) { ${block()} }`;
    return random.make([update, update, choice, choice, caught, caught, caught, end]);
  }
}
