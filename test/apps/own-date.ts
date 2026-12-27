import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const Body = z.object({ id: z.int32().min(1) });

app.post('/tasks', input(z.object({ total: z.int32().min(0).max(1_000) })), async (c) => {
  const { total } = c.req.valid('json');
  const task = await c.env.tasks.insert({ total, done: 0 });
  return c.json({ id: task.id }, 201);
});

// The clock is never before 1970, so the bug shows only when `Date` is the variable.
app.post('/own-now', input(Body), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  const Date = { now: () => -5 };
  if (Date.now() >= 0) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/own-new-date', input(Body), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  class Date {
    readonly isMine = true;
  }
  if (!new Date().isMine) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

// The moment is after the year 2128. The real clock cannot show it, so only the checker's clock finds the bug.
app.post('/clock', input(Body), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  if (Date.now() <= 5_000_000_000_000) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

// The function writes a variable outside the loop. A table without rows never calls it, and then the bug shows.
app.post('/own-now-in-a-row-loop', input(Body), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  let called = false;
  const Date = {
    now: () => {
      called = true;
      return 0;
    },
  };
  for (const each of await c.env.tasks.where((row) => row.done > 0)) await c.env.tasks.update(each.id, { done: Date.now() });
  if (called) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});
