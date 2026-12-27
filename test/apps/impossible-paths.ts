import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// The checker takes each condition as true and as false, also when an earlier condition decided it already. So it follows paths that no request takes.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const Id = z.object({ id: z.int32().min(1) });
app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 0 });
  return c.json({}, 201);
});

// `extra` is there whenever the second condition holds.
app.post('/asks-twice', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  const extra = task.total > 5 ? { done: 1 } : undefined;
  if (task.total > 5) await c.env.tasks.update(id, { done: extra!.done });
  return c.json({}, 200);
});

// Here a total of 4 or 5 meets the second condition alone, so a real request fails with the same error.
app.post('/asks-two-things', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  const extra = task.total > 5 ? { done: 1 } : undefined;
  if (task.total > 3) await c.env.tasks.update(id, { done: extra!.done });
  return c.json({}, 200);
});

// The checker follows 256 paths at most. The last one of them is impossible and ends with the error, and the bug is on a path after it.
app.post('/bug-after-256-paths', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  const extra = task.total > 5 ? { done: 1 } : undefined;
  if (!extra) {
    await c.env.tasks.update(id, { done: task.total + 1 });
    return c.json({}, 200);
  }
  let count = 0;
  for (const step of [1, 2, 3, 4, 5, 6, 7]) if (task.done > step) count += 1;
  if (task.total > 5) return c.json({ count }, 200);
  return c.json({ most: (undefined as unknown as { readonly most: number }).most }, 200);
});
