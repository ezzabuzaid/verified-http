import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// Only the first invariant can be judged. The others fail on the plain values of the replay too, as soon as the table has a row.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

const limits: { readonly daily?: { readonly most: number } } = {};

export const invariants = schema.invariants({
  plain: (db) => db.tasks.every((task) => task.done <= task.total),
  'with the environment': (db) => db.tasks.every((task) => task.done <= Number(process.env['MAX'] ?? '1000')),
  'with a missing limit': (db) => db.tasks.every((task) => task.done <= limits.daily!.most),
  'with a catch': (db) =>
    db.tasks.every((task) => {
      try {
        return task.done <= Number(process.env['MAX'] ?? '1000');
      } catch {
        return false;
      }
    }),
});

export const app = defineApp(schema);

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 0 });
  return c.json({}, 201);
});

app.post('/bug', input(z.object({ id: z.int32().min(1) })), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});
