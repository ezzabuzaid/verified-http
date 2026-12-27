import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// The checker cannot read the invariant about `total`. `/finish` is right, and only that invariant shows it.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'a total is at most 500': (db) => db.tasks.every((task) => Math.abs(task.total) <= 500),
  'a done part is at most 500': (db) => db.tasks.every((task) => task.done <= 500),
});

export const app = defineApp(schema);

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 0 });
  return c.json({}, 201);
});

app.post('/finish', input(z.object({ id: z.int32().min(1) })), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  await c.env.tasks.update(id, { done: task.total });
  return c.json({}, 200);
});
