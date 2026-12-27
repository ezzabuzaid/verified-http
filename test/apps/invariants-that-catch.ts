import * as z from 'zod';
import { database, defineApp, input, integer, table, text } from '../../src/index.ts';

const limits: { readonly daily?: { readonly most: number } } = {};

// The first read of `most` throws, so both invariants with a `catch` always end in it.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }), status: text() }),
});

export const invariants = schema.invariants({
  plain: (db) => db.tasks.every((task) => task.done <= task.total),
  // Read as "no row exists", this one would prove every route for the plain invariant.
  'gives false': (db) =>
    db.tasks.every((task) => {
      try {
        return task.done <= limits.daily!.most;
      } catch {
        return false;
      }
    }),
  'gives true': (db) =>
    db.tasks.every((task) => {
      try {
        return task.done <= limits.daily!.most;
      } catch {
        return true;
      }
    }),
});

export const app = defineApp(schema);

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 0, status: 'open' });
  return c.json({}, 201);
});

app.post('/bug', input(z.object({ id: z.int32().min(1) })), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});
