import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// The right sides here look like plain conditions, but each one acts or throws. JavaScript runs them only when `amount` is more than 5.
// Each route can write a `done` that is larger than `total` for a smaller amount.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

class Turnstile {
  passed = false;
  get isOpen(): boolean {
    this.passed = true;
    return true;
  }
  valueOf(): number {
    this.passed = true;
    return 1;
  }
}

const limits: { readonly daily?: { readonly most: number } } = {};

const Body = z.object({ id: z.int32().min(1), amount: z.int32().min(0).max(10) });

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 0 });
  return c.json({}, 201);
});

const route = (path: string, passes: (amount: number, turnstile: Turnstile) => void) =>
  app.post(path, input(Body), async (c) => {
    const { id, amount } = c.req.valid('json');
    const task = await c.env.tasks.get(id);
    if (!task) return c.json({}, 404);
    const turnstile = new Turnstile();
    passes(amount, turnstile);
    if (turnstile.passed) return c.json({}, 409);
    await c.env.tasks.update(id, { done: task.total + 1 });
    return c.json({}, 200);
  });

route('/getter', (amount, turnstile) => {
  if (amount > 5 && turnstile.isOpen) return;
});
route('/getter-behind-two', (amount, turnstile) => {
  if (amount > 5 && amount < 9 && turnstile.isOpen) return;
});
route('/getter-inside-two', (amount, turnstile) => {
  if (amount > 5 && (amount > 8 || turnstile.isOpen)) return;
});
route('/value-of', (amount, turnstile) => {
  if (amount > 5 && Number(1) < (turnstile as unknown as number)) return;
});
route('/throws', (amount) => {
  if (amount > 5 && limits.daily!.most > 3) return;
});
