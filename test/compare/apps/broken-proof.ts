import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../../src/index.ts';

// A route under `/bug` can write a `done` that is larger than `total`, and no other route can. test/compare.test.ts has a front end that says PROVED for all of them.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'done within total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const Body = z.object({ id: z.int32().min(1), amount: z.int32().min(0).max(10) });

app.post('/tasks', input(z.object({ total: z.int32().min(0).max(1_000) })), async (c) => {
  await c.env.tasks.insert({ total: c.req.valid('json').total, done: 0 });
  return c.json({}, 201);
});

// Two requests break the invariant: one that makes a task, and this one. The executor does not follow `Boolean`.
app.post('/bug', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task || Boolean(amount > 5)) return c.json({}, 409);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/right', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task || Boolean(amount > 5)) return c.json({}, 409);
  await c.env.tasks.update(id, { done: task.total });
  return c.json({}, 200);
});

// The clock is behind the second 1970-01-01T00:00:01Z only when somebody sets it back.
app.post('/bug/early', async (c) => {
  if (Date.now() < 1_000) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

// It never ends, and it never lets another function run.
app.post('/spin', input(Body), async (c) => {
  let steps = 0;
  while (steps >= 0) steps += 1;
  await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});
