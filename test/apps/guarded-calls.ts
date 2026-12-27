import { HTTPException } from 'hono/http-exception';
import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// A route under `/bug/` can write a `done` that is larger than `total`. A route under `/right/` cannot.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const Body = z.object({ amount: z.int32().min(0).max(10) });

app.post('/right/tasks', input(Body), async (c) => {
  await c.env.tasks.insert({ total: c.req.valid('json').amount, done: 0 });
  return c.json({}, 201);
});

app.post('/right/listed', input(Body), async (c) => {
  const allowed = new Set([1, 2, 3]);
  if (!allowed.has(Math.max(1, 2)) || ![4, 5].includes(4)) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/listed', input(Body), async (c) => {
  const allowed = new Set([1, 2, 3]);
  if (allowed.has(Math.max(1, 2)) && [4, 5].includes(4)) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/right/throws', input(Body), async (c) => {
  await c.env.tasks.insert({ total: 0, done: 1 });
  throw new Error('undo');
});

app.post('/right/throws-of-hono', input(Body), async (c) => {
  await c.env.tasks.insert({ total: 0, done: 1 });
  throw new HTTPException(500, { message: 'undo' });
});

app.post('/bug/own-code', input(Body), async (c) => {
  const { amount } = c.req.valid('json');
  class Rule {
    readonly #limit: number;
    constructor(limit: number) {
      this.#limit = limit;
    }
    #isAbove(size: number): boolean {
      return size > this.#limit;
    }
    static of(limit: number): Rule {
      return new Rule(limit);
    }
    allows(size: number): boolean {
      return !this.#isAbove(size);
    }
  }
  const key = 'isSmall';
  const rules = { [key]: (size: number): boolean => Rule.of(5).allows(size) };
  if (!isSmall(amount)) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
  function isSmall(size: number): boolean {
    return rules[key](size);
  }
});

app.post('/bug/max', input(Body), async (c) => {
  const { amount } = c.req.valid('json');
  if (Math.max(amount, 5) !== 5) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/status', input(Body), async (c) => {
  await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, (200 + c.req.valid('json').amount) as 200);
});

app.post('/bug/status-in-an-object', input(Body), async (c) => {
  await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, { status: (200 + c.req.valid('json').amount) as 200 });
});

app.post('/bug/native-filter', input(Body), async (c) => {
  if (!(await c.env.tasks.some(Object.isFrozen))) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/push-in-a-filter', input(Body), async (c) => {
  const seen: number[] = [];
  await c.env.tasks.some((row) => {
    seen.push(1);
    return row.done > 0;
  });
  if (seen.length === 0) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/push-in-a-loop', input(Body), async (c) => {
  const seen: number[] = [];
  for (const row of await c.env.tasks.where((each) => each.done > 0)) {
    const same = seen;
    same.push(1);
    await c.env.tasks.update(row.id, { done: 0 });
  }
  if (seen.length !== 1) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/callback', input(Body), async (c) => {
  const { amount } = c.req.valid('json');
  if ([1, 2, 3].map((each) => each + amount).length === 3) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/rows', input(Body), async (c) => {
  const rows = await c.env.tasks.where((row) => row.done > 0);
  (rows as unknown as readonly unknown[]).slice(1);
  await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/chain-over-lines', input(Body), async (c) => {
  const { amount } = c.req.valid('json');
  const isListed = [1, 2]
    .concat([3])
    .includes(amount);
  if (isListed) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});
