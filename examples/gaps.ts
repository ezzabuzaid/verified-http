import * as z from 'zod';
import { database, defineApp, input, integer, table, text } from '../src/index.ts';

// Each /behind- route below has a real bug: it can write a `done` that is larger than `total`.
// The call guard refuses Boolean(), has() of a Set and includes(), so those three routes are UNKNOWN. The routes behind switch, typeof and a variable outside the handler are still PROVED, which is wrong (#11514).
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }), status: text() }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const Id = z.int32().min(1);
const Body = z.object({ id: Id, amount: z.int32().min(0).max(10) });

app.post('/tasks', input(z.object({ total: z.int32().min(0).max(1_000), status: z.enum(['open', 'closed']) })), async (c) => {
  const { total, status } = c.req.valid('json');
  const task = await c.env.tasks.insert({ total, done: 0, status });
  return c.json({ id: task.id }, 201);
});

app.post('/behind-switch', input(Body), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  switch (task.status) {
    case 'open':
      await c.env.tasks.update(id, { done: task.total + 1 });
      break;
    default:
      break;
  }
  return c.json({}, 200);
});

app.post('/behind-typeof', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  if (typeof amount !== 'number') return c.json({}, 400);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/behind-boolean', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  if (Boolean(amount > 5)) return c.json({}, 409);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/behind-set', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  const risky = new Set([1, 2, 3]);
  if (!risky.has(amount)) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/behind-includes', input(Body), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  if (!['open', 'closed'].includes(task.status)) return c.json({}, 409);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

let requests = 0;
app.post('/behind-module-state', input(Body), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  requests += 1;
  if (requests < 1_000_000) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});
