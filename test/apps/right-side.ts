import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// `/bug-…` routes can write a `done` that is larger than `total`. The bug needs a request for which JavaScript does not run the right side.
// Each `/safe-…` route keeps the invariant only because JavaScript does run the right side.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const Body = z.object({ id: z.int32().min(1), amount: z.int32().min(0).max(10) });

app.post('/tasks', input(z.object({ total: z.int32().min(0).max(1_000) })), async (c) => {
  const { total } = c.req.valid('json');
  const task = await c.env.tasks.insert({ total, done: 0 });
  return c.json({ id: task.id }, 201);
});

app.post('/bug-write-behind-and', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  let stop = false;
  amount > 5 && (stop = true);
  if (stop) return c.json({}, 409);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/safe-write-behind-and', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  let done = task.total + 1;
  amount >= 0 && (done = task.total);
  await c.env.tasks.update(id, { done });
  return c.json({}, 200);
});

app.post('/bug-write-behind-or', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  let stop = false;
  amount > 5 || (stop = true);
  if (stop) return c.json({}, 409);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/safe-write-behind-or', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  let done = task.total + 1;
  amount < 0 || (done = task.total);
  await c.env.tasks.update(id, { done });
  return c.json({}, 200);
});

app.post('/bug-call-behind-and', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  const seen: string[] = [];
  amount > 5 && seen.push('large');
  if (seen.length > 0) return c.json({}, 409);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/safe-call-behind-and', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  const seen: string[] = [];
  amount >= 0 && seen.push('any');
  await c.env.tasks.update(id, { done: task.total + (seen.length > 0 ? 0 : 1) });
  return c.json({}, 200);
});
